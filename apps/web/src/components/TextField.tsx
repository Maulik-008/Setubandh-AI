import { TextInput } from '@astryxdesign/core/TextInput';
import { PasswordReveal, type PasswordRevealLabels } from '@setubandh/ui';
import type { TFunction } from 'i18next';
import type { ComponentProps } from 'react';
import { Controller, type Control, type FieldPath, type FieldValues } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

type TextInputProps = ComponentProps<typeof TextInput>;

interface TextFieldProps<T extends FieldValues> {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  type?: TextInputProps['type'];
  autoComplete?: string;
  description?: string;
  inputMode?: TextInputProps['inputMode'];
  hasAutoFocus?: boolean;
  isOptional?: boolean;
  /** Help text that sits elsewhere on the page. */
  'aria-describedby'?: string;
}

const revealLabels = (t: TFunction): PasswordRevealLabels => ({
  show: t('fields.reveal.show'),
  hide: t('fields.reveal.hide'),
  showName: t('fields.reveal.showName'),
  hideName: t('fields.reveal.hideName'),
  shown: t('fields.reveal.shown'),
  hidden: t('fields.reveal.hidden'),
});

/**
 * An Astryx TextInput bound to react-hook-form. The error shows under the field (attached
 * status, announced by Astryx); validation runs on submit (craft: never disable submit). A
 * password can be shown and hidden (redesign phase 7).
 */
export function TextField<T extends FieldValues>({ control, name, ...props }: TextFieldProps<T>) {
  const { t } = useTranslation();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => {
        const input = (type: TextInputProps['type']) => (
          <TextInput
            {...props}
            type={type}
            htmlName={name}
            value={field.value ?? ''}
            onChange={(value) => field.onChange(value)}
            isRequired={!props.isOptional}
            width="100%"
            status={
              fieldState.error ? { type: 'error', message: fieldState.error.message } : undefined
            }
          />
        );
        if (props.type !== 'password') return input(props.type);
        return <PasswordReveal labels={revealLabels(t)}>{input}</PasswordReveal>;
      }}
    />
  );
}
