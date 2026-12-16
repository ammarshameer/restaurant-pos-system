import React from 'react';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  size?: 'sm' | 'md' | 'lg';
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ size = 'md', className = '', ...rest }, ref) => {
    const classes = ['form-input', 'ui-textarea', `ui-textarea-${size}`, className]
      .filter(Boolean)
      .join(' ');
    return <textarea ref={ref} className={classes} {...rest} />;
  }
);

Textarea.displayName = 'Textarea';

