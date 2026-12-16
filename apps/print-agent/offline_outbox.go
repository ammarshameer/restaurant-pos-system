package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type OutboxPayment struct {
	ClientID  string  `json:"clientId"`
	Amount    float64 `json:"amount"`
	Method    string  `json:"method"`
	TipAmount float64 `json:"tipAmount,omitempty"`
}

type OutboxEntry struct {
	ClientRef  string          `json:"clientRef"`
	RestaurantID string        `json:"restaurantId"`
	Payload    json.RawMessage `json:"payload"`
	Payment    *OutboxPayment  `json:"payment"`
	CreatedAt  string          `json:"createdAt"`
	TempNumber string          `json:"tempNumber"`
	Status     string          `json:"status"`
	SyncingSince string        `json:"syncingSince,omitempty"`
	Attempts   int             `json:"attempts"`
	LastError  string          `json:"lastError,omitempty"`
}

type OutboxFile struct {
	Entries []OutboxEntry `json:"entries"`
}

type offlineStore struct {
	mu   sync.Mutex
	path string
	syncMu sync.Mutex
	lastSync syncConfig
}

func newOfflineStore(path string) *offlineStore {
	return &offlineStore{path: path}
}

func (s *offlineStore) load() (OutboxFile, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return OutboxFile{Entries: []OutboxEntry{}}, nil
		}
		return OutboxFile{}, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return OutboxFile{Entries: []OutboxEntry{}}, nil
	}
	var f OutboxFile
	if err := json.Unmarshal(data, &f); err != nil {
		return OutboxFile{}, err
	}
	if f.Entries == nil {
		f.Entries = []OutboxEntry{}
	}
	return f, nil
}

func (s *offlineStore) save(f OutboxFile) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *offlineStore) list(restaurantID string) ([]OutboxEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.load()
	if err != nil {
		return nil, err
	}
	out := make([]OutboxEntry, 0, len(f.Entries))
	for _, e := range f.Entries {
		if restaurantID == "" || e.RestaurantID == restaurantID {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out, nil
}

func (s *offlineStore) get(clientRef string) (*OutboxEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.load()
	if err != nil {
		return nil, err
	}
	for i := range f.Entries {
		if f.Entries[i].ClientRef == clientRef {
			cp := f.Entries[i]
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *offlineStore) upsert(entry OutboxEntry) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.load()
	if err != nil {
		return err
	}
	if entry.Status == "" {
		entry.Status = "PENDING"
	}
	updated := false
	for i := range f.Entries {
		if f.Entries[i].ClientRef == entry.ClientRef {
			// preserve attempts/lastError when not provided
			if entry.Attempts == 0 {
				entry.Attempts = f.Entries[i].Attempts
			}
			if entry.LastError == "" {
				entry.LastError = f.Entries[i].LastError
			}
			f.Entries[i] = entry
			updated = true
			break
		}
	}
	if !updated {
		f.Entries = append(f.Entries, entry)
	}
	return s.save(f)
}

func (s *offlineStore) update(clientRef string, patch map[string]any) (*OutboxEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.load()
	if err != nil {
		return nil, err
	}
	for i := range f.Entries {
		if f.Entries[i].ClientRef == clientRef {
			// merge via json roundtrip
			b, _ := json.Marshal(f.Entries[i])
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			for k, v := range patch {
				m[k] = v
			}
			nb, _ := json.Marshal(m)
			var updated OutboxEntry
			if err := json.Unmarshal(nb, &updated); err != nil {
				return nil, err
			}
			f.Entries[i] = updated
			if err := s.save(f); err != nil {
				return nil, err
			}
			cp := f.Entries[i]
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *offlineStore) remove(clientRef string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := s.load()
	if err != nil {
		return false, err
	}
	n := make([]OutboxEntry, 0, len(f.Entries))
	found := false
	for _, e := range f.Entries {
		if e.ClientRef == clientRef {
			found = true
			continue
		}
		n = append(n, e)
	}
	if !found {
		return false, nil
	}
	f.Entries = n
	return true, s.save(f)
}

func (s *offlineStore) count(restaurantID string) (int, error) {
	items, err := s.list(restaurantID)
	if err != nil {
		return 0, err
	}
	return len(items), nil
}

type syncResult struct {
	Synced    int    `json:"synced"`
	Remaining int    `json:"remaining"`
	Failed    string `json:"failed,omitempty"`
}

type syncConfig struct {
	BackendURL   string `json:"backendUrl"`
	RestaurantID string `json:"restaurantId"`
	SyncToken    string `json:"syncToken"`
}

func isNonRetryableSyncStatus(status int) bool {
	if status >= 400 && status < 500 {
		switch status {
		case 401, 403, 408, 425, 429:
			return false // auth/rate-limit/timeout: retry later (or stop for auth)
		default:
			return true // includes 409/validation: needs review, do not block queue
		}
	}
	return false
}

func isAuthSyncStatus(status int) bool { return status == 401 || status == 403 }

func (s *offlineStore) syncOnce(cfg config, override syncConfig) (syncResult, error) {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	effective := cfg
	s.mu.Lock()
	last := s.lastSync
	s.mu.Unlock()
	// prefer explicit override, then last known config from frontend, then file/env config
	merge := func(o syncConfig) {
		if strings.TrimSpace(o.BackendURL) != "" { effective.BackendURL = strings.TrimRight(strings.TrimSpace(o.BackendURL), "/") }
		if strings.TrimSpace(o.RestaurantID) != "" { effective.RestaurantID = strings.TrimSpace(o.RestaurantID) }
		if strings.TrimSpace(o.SyncToken) != "" { effective.SyncToken = strings.TrimSpace(o.SyncToken) }
	}
	merge(last)
	merge(override)
	if strings.TrimSpace(override.BackendURL) != "" || strings.TrimSpace(override.SyncToken) != "" || strings.TrimSpace(override.RestaurantID) != "" {
		s.mu.Lock(); s.lastSync = syncConfig{BackendURL: effective.BackendURL, RestaurantID: effective.RestaurantID, SyncToken: effective.SyncToken}; s.mu.Unlock()
		_ = s.persistSyncConfig()
	}
	if effective.BackendURL == "" || effective.SyncToken == "" || effective.RestaurantID == "" {
		// try persisted config (survives restart)
		_ = s.loadSyncConfig()
		s.mu.Lock(); last = s.lastSync; s.mu.Unlock()
		merge(last)
		if effective.BackendURL == "" || effective.SyncToken == "" || effective.RestaurantID == "" {
			items, _ := s.list(effective.RestaurantID)
			return syncResult{Remaining: len(items), Failed: "sync not configured (backendUrl/syncToken/restaurantId missing)"}, nil
		}
	}
	entries, err := s.list(effective.RestaurantID)
	if err != nil {
		return syncResult{}, err
	}
	synced := 0
	var failed string
	for _, entry := range entries {
		if entry.Status == "FAILED" {
			continue
		}
		_, _ = s.update(entry.ClientRef, map[string]any{"status": "SYNCING", "syncingSince": time.Now().UTC().Format(time.RFC3339)})
		// create order
		orderID, statusCode, err := postJSON(effective, "/api/orders", entry.Payload)
		if err != nil {
			failed = err.Error()
			msg := failed
			nextStatus := "PENDING"
			if isAuthSyncStatus(statusCode) {
				msg = "Sign in required to sync: " + failed
			} else if isNonRetryableSyncStatus(statusCode) {
				msg = "Needs review (will not retry automatically): " + failed
				nextStatus = "FAILED"
			}
			_, _ = s.update(entry.ClientRef, map[string]any{"status": nextStatus, "syncingSince": "", "attempts": entry.Attempts + 1, "lastError": msg})
			if isNonRetryableSyncStatus(statusCode) {
				continue
			}
			break
		}
		// payment
		if entry.Payment != nil {
			pay := map[string]any{
				"orderId":  orderID,
				"clientId": entry.Payment.ClientID,
				"amount":   entry.Payment.Amount,
				"method":   "CASH",
				"tipAmount": entry.Payment.TipAmount,
			}
			if orderID == "" {
				// fall back to payload id
				var p map[string]any
				_ = json.Unmarshal(entry.Payload, &p)
				if id, _ := p["id"].(string); id != "" {
					pay["orderId"] = id
				}
			}
			pb, _ := json.Marshal(pay)
			if _, statusCode, err := postJSON(effective, "/api/payments", pb); err != nil {
				failed = err.Error()
				msg := failed
				nextStatus := "PENDING"
				if isAuthSyncStatus(statusCode) {
					msg = "Sign in required to sync: " + failed
				} else if isNonRetryableSyncStatus(statusCode) {
					msg = "Needs review (will not retry automatically): " + failed
					nextStatus = "FAILED"
				}
				_, _ = s.update(entry.ClientRef, map[string]any{"status": nextStatus, "syncingSince": "", "attempts": entry.Attempts + 1, "lastError": msg})
				if isNonRetryableSyncStatus(statusCode) {
					continue
				}
				break
			}
		}
		_, _ = s.remove(entry.ClientRef)
		synced++
	}
	remaining, _ := s.count(effective.RestaurantID)
	return syncResult{Synced: synced, Remaining: remaining, Failed: failed}, nil
}

func postJSON(cfg config, path string, body []byte) (string, int, error) {
	base := strings.TrimRight(cfg.BackendURL, "/")
	// Avoid /api/api when base already includes /api and path does too.
	if strings.HasSuffix(base, "/api") && strings.HasPrefix(path, "/api/") {
		base = strings.TrimSuffix(base, "/api")
	}
	url := base + path
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.SyncToken)
	if cfg.RestaurantID != "" {
		req.Header.Set("X-Restaurant-Id", cfg.RestaurantID)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(respBody))
		if msg == "" {
			msg = resp.Status
		}
		return "", resp.StatusCode, fmt.Errorf("sync %s failed: %s", path, msg)
	}
	var m map[string]any
	_ = json.Unmarshal(respBody, &m)
	if id, ok := m["id"].(string); ok {
		return id, resp.StatusCode, nil
	}
	// nested order
	if o, ok := m["order"].(map[string]any); ok {
		if id, ok := o["id"].(string); ok {
			return id, resp.StatusCode, nil
		}
	}
	return "", resp.StatusCode, nil
}


func (s *offlineStore) configPath() string { return s.path + ".config.json" }

func (s *offlineStore) persistSyncConfig() error {
	s.mu.Lock()
	cfg := s.lastSync
	s.mu.Unlock()
	if cfg.BackendURL == "" && cfg.RestaurantID == "" && cfg.SyncToken == "" { return nil }
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil { return err }
	tmp := s.configPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil { return err }
	return os.Rename(tmp, s.configPath())
}

func (s *offlineStore) loadSyncConfig() error {
	b, err := os.ReadFile(s.configPath())
	if err != nil { return err }
	var cfg syncConfig
	if err := json.Unmarshal(b, &cfg); err != nil { return err }
	s.mu.Lock(); s.lastSync = cfg; s.mu.Unlock()
	return nil
}

func (s *offlineStore) recoverStaleSyncing() {
	s.mu.Lock(); defer s.mu.Unlock()
	f, err := s.load()
	if err != nil { return }
	changed := false
	now := time.Now()
	for i := range f.Entries {
		if f.Entries[i].Status != "SYNCING" { continue }
		if f.Entries[i].SyncingSince == "" { f.Entries[i].Status = "PENDING"; f.Entries[i].SyncingSince = ""; changed = true; continue }
		t, err := time.Parse(time.RFC3339, f.Entries[i].SyncingSince)
		if err != nil || now.Sub(t) > 90*time.Second {
			f.Entries[i].Status = "PENDING"
			f.Entries[i].SyncingSince = ""
			changed = true
		}
	}
	if changed { _ = s.save(f) }
}

func (s *offlineStore) startBackgroundSync(cfg config) {
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for range ticker.C {
			res, err := s.syncOnce(cfg, syncConfig{})
			if err != nil {
				log.Printf("[print-agent] offline sync error: %v", err)
				continue
			}
			if res.Synced > 0 || res.Failed != "" {
				log.Printf("[print-agent] offline sync: synced=%d remaining=%d failed=%s", res.Synced, res.Remaining, res.Failed)
			}
		}
	}()
}
