import React from 'react';
import type { ControlSize } from './Input';

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  size?: ControlSize;
}

const SIZE_CLASS: Record<ControlSize, string> = {
  xs: 'ui-control-xs',
  sm: 'ui-control-sm',
  md: 'ui-control-md',
  lg: 'ui-control-lg',
};

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ size = 'md', className = '', children, ...rest }, ref) => {
    const classes = ['form-select', SIZE_CLASS[size], className].filter(Boolean).join(' ');
    return (
      <select ref={ref} className={classes} {...rest}>
        {children}
      </select>
    );
  }
);

Select.displayName = 'Select';

