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

func (s *offlineStore) syncOnce(cfg config, override syncConfig) (syncResult, error) {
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
	}
	if effective.BackendURL == "" || effective.SyncToken == "" || effective.RestaurantID == "" {
		items, _ := s.list(effective.RestaurantID)
		return syncResult{Remaining: len(items), Failed: "sync not configured (backendUrl/syncToken/restaurantId missing)"}, nil
	}
	entries, err := s.list(effective.RestaurantID)
	if err != nil {
		return syncResult{}, err
	}
	synced := 0
	var failed string
	for _, entry := range entries {
		_, _ = s.update(entry.ClientRef, map[string]any{"status": "SYNCING", "syncingSince": time.Now().UTC().Format(time.RFC3339)})
		// create order
		orderID, err := postJSON(effective, "/api/orders", entry.Payload)
		if err != nil {
			failed = err.Error()
			_, _ = s.update(entry.ClientRef, map[string]any{"status": "PENDING", "syncingSince": "", "attempts": entry.Attempts + 1, "lastError": failed})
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
			if _, err := postJSON(effective, "/api/payments", pb); err != nil {
				failed = err.Error()
				_, _ = s.update(entry.ClientRef, map[string]any{"status": "PENDING", "syncingSince": "", "attempts": entry.Attempts + 1, "lastError": failed})
				break
			}
		}
		_, _ = s.remove(entry.ClientRef)
		synced++
	}
	remaining, _ := s.count(effective.RestaurantID)
	return syncResult{Synced: synced, Remaining: remaining, Failed: failed}, nil
}

func postJSON(cfg config, path string, body []byte) (string, error) {
	base := strings.TrimRight(cfg.BackendURL, "/")
	// Avoid /api/api when base already includes /api and path does too.
	if strings.HasSuffix(base, "/api") && strings.HasPrefix(path, "/api/") {
		base = strings.TrimSuffix(base, "/api")
	}
	url := base + path
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.SyncToken)
	if cfg.RestaurantID != "" {
		req.Header.Set("X-Restaurant-Id", cfg.RestaurantID)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(respBody))
		if msg == "" {
			msg = resp.Status
		}
		return "", fmt.Errorf("sync %s failed: %s", path, msg)
	}
	var m map[string]any
	_ = json.Unmarshal(respBody, &m)
	if id, ok := m["id"].(string); ok {
		return id, nil
	}
	// nested order
	if o, ok := m["order"].(map[string]any); ok {
		if id, ok := o["id"].(string); ok {
			return id, nil
		}
	}
	return "", nil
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
