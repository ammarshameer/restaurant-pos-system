import React from 'react';

export interface FormFieldProps {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  htmlFor?: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  hint,
  error,
  required,
  htmlFor,
  className = '',
  style,
  children,
}) => (
  <div className={['ui-form-field', className].filter(Boolean).join(' ')} style={style}>
    {label && (
      <label className="form-label" htmlFor={htmlFor}>
        {label}
        {required && <span className="ui-required-mark"> *</span>}
        {hint && <span className="label-hint">{hint}</span>}
      </label>
    )}
    {children}
    {error && <div className="ui-field-error">{error}</div>}
  </div>
);

