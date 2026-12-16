import React from 'react';

export type BadgeVariant = 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export const Badge: React.FC<BadgeProps> = ({
  variant = 'default',
  className = '',
  children,
  ...rest
}) => (
  <span
    className={['badge', `ui-badge-${variant}`, className].filter(Boolean).join(' ')}
    {...rest}
  >
    {children}
  </span>
);

