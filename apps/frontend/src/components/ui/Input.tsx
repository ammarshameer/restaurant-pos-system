import React from 'react';

export type ControlSize = 'xs' | 'sm' | 'md' | 'lg';

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  size?: ControlSize;
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  wrapperClassName?: string;
  wrapperStyle?: React.CSSProperties;
}

const SIZE_CLASS: Record<ControlSize, string> = {
  xs: 'ui-control-xs',
  sm: 'ui-control-sm',
  md: 'ui-control-md',
  lg: 'ui-control-lg',
};

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      size = 'md',
      prefix,
      suffix,
      className = '',
      wrapperClassName = '',
      wrapperStyle,
      ...rest
    },
    ref
  ) => {
    const inputClasses = [
      'form-input',
      SIZE_CLASS[size],
      prefix ? 'ui-input-has-prefix' : '',
      suffix ? 'ui-input-has-suffix' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    if (!prefix && !suffix) {
      return <input ref={ref} className={inputClasses} {...rest} />;
    }

    return (
      <div
        className={['ui-input-wrap', wrapperClassName].filter(Boolean).join(' ')}
        style={wrapperStyle}
      >
        {prefix && <span className="ui-input-addon ui-input-prefix">{prefix}</span>}
        <input ref={ref} className={inputClasses} {...rest} />
        {suffix && <span className="ui-input-addon ui-input-suffix">{suffix}</span>}
      </div>
    );
  }
);

Input.displayName = 'Input';

