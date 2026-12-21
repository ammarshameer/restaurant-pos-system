import React, { useEffect, useRef, useState } from 'react';
import {
  type BusinessDateRange,
  formatDisplayDate,
  toInputDateString,
} from '../../utils/businessDay';
import { Input } from './Input';
import { Button } from './Button';

export interface DateRangeValue {
  range: BusinessDateRange;
  fromDate: string;
  toDate: string;
}

export interface DateRangeFilterProps {
  value: DateRangeValue;
  onChange: (next: DateRangeValue) => void;
  label?: string;
  allowAll?: boolean;
  align?: 'left' | 'right';
  className?: string;
  style?: React.CSSProperties;
}

export function getPeriodTriggerLabel(value: DateRangeValue): string {
  switch (value.range) {
    case 'all':
      return 'All Dates';
    case 'today':
      return 'Today';
    case 'yesterday':
      return 'Yesterday';
    case 'week':
      return 'Last 7 days';
    case '30d':
      return 'Last 30 days';
    case 'month':
      return 'This Month';
    case 'periodic': {
      const from = formatDisplayDate(value.fromDate);
      const to = formatDisplayDate(value.toDate || value.fromDate);
      return from && to ? `${from} - ${to}` : 'Periodic';
    }
    case 'asOn': {
      const d = formatDisplayDate(value.fromDate);
      return d ? `As On ${d}` : 'As On';
    }
    case 'custom': {
      const d = formatDisplayDate(value.fromDate);
      return d || 'Custom Date';
    }
    default:
      return 'Today';
  }
}

export function createDefaultDateRange(
  range: BusinessDateRange = 'today'
): DateRangeValue {
  const today = toInputDateString(new Date());
  return {
    range,
    fromDate: today,
    toDate: today,
  };
}

export const DateRangeFilter: React.FC<DateRangeFilterProps> = ({
  value,
  onChange,
  label = 'Period',
  allowAll = false,
  align = 'left',
  className = '',
  style,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const presets: Array<{ key: BusinessDateRange; label: string }> = [
    ...(allowAll ? [{ key: 'all' as BusinessDateRange, label: 'All Dates' }] : []),
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: 'week', label: 'Last 7 days' },
    { key: '30d', label: 'Last 30 days' },
    { key: 'month', label: 'This Month' },
    { key: 'periodic', label: 'Periodic' },
    { key: 'asOn', label: 'As On' },
  ];

  const showSidePanel = value.range === 'periodic' || value.range === 'asOn';

  const handleSelectPreset = (key: BusinessDateRange) => {
    const today = toInputDateString(new Date());
    if (key === 'periodic') {
      onChange({
        range: 'periodic',
        fromDate: value.fromDate || today,
        toDate: value.toDate || value.fromDate || today,
      });
      return;
    }
    if (key === 'asOn') {
      onChange({
        range: 'asOn',
        fromDate: value.fromDate || today,
        toDate: value.fromDate || today,
      });
      return;
    }
    onChange({
      ...value,
      range: key,
    });
    setOpen(false);
  };

  return (
    <div
      ref={rootRef}
      className={['ui-period-filter', className].filter(Boolean).join(' ')}
      style={style}
    >
      {label && <label className="form-label">{label}</label>}
      <button
        type="button"
        className={`ui-period-trigger ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className="ui-period-trigger-left">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="ui-period-icon"
          >
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
          <span className="ui-period-value">{getPeriodTriggerLabel(value)}</span>
        </span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`ui-period-chevron ${open ? 'is-open' : ''}`}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div
          className={`ui-period-popover ${align === 'right' ? 'align-right' : 'align-left'} ${
            showSidePanel ? 'has-panel' : ''
          }`}
          role="dialog"
          aria-label="Select date period"
        >
          <div className="ui-period-presets">
            {presets.map((preset) => {
              const active = value.range === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  className={`ui-period-option ${active ? 'is-active' : ''}`}
                  onClick={() => handleSelectPreset(preset.key)}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {value.range === 'periodic' && (
            <div className="ui-period-panel">
              <div className="ui-period-panel-grid">
                <div className="ui-form-field">
                  <label className="form-label">From</label>
                  <Input
                    type="date"
                    size="md"
                    value={value.fromDate}
                    max={value.toDate || undefined}
                    onChange={(e) => {
                      const nextFrom = e.target.value;
                      onChange({
                        range: 'periodic',
                        fromDate: nextFrom,
                        toDate:
                          value.toDate && nextFrom && value.toDate < nextFrom
                            ? nextFrom
                            : value.toDate,
                      });
                    }}
                  />
                </div>
                <div className="ui-form-field">
                  <label className="form-label">To</label>
                  <Input
                    type="date"
                    size="md"
                    value={value.toDate}
                    min={value.fromDate || undefined}
                    onChange={(e) => {
                      const nextTo = e.target.value;
                      onChange({
                        range: 'periodic',
                        fromDate:
                          value.fromDate && nextTo && value.fromDate > nextTo
                            ? nextTo
                            : value.fromDate,
                        toDate: nextTo,
                      });
                    }}
                  />
                </div>
              </div>
              <div className="ui-period-panel-footer">
                <Button variant="primary" size="sm" onClick={() => setOpen(false)}>
                  Apply
                </Button>
              </div>
            </div>
          )}

          {value.range === 'asOn' && (
            <div className="ui-period-panel">
              <div className="ui-form-field">
                <label className="form-label">As On Date</label>
                <Input
                  type="date"
                  size="md"
                  value={value.fromDate}
                  onChange={(e) =>
                    onChange({
                      range: 'asOn',
                      fromDate: e.target.value,
                      toDate: e.target.value,
                    })
                  }
                />
                <span style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                  Shows records up to the end of this shift day.
                </span>
              </div>
              <div className="ui-period-panel-footer">
                <Button variant="primary" size="sm" onClick={() => setOpen(false)}>
                  Apply
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

