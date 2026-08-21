import { Controller, type Control, type FieldPath, type FieldValues } from 'react-hook-form';

import { TextInput, type TextInputProps } from '@/components/form/text-input';

/**
 * The single bridge between React Hook Form and the design system's TextInput.
 *
 * Without it every form would repeat the same `<Controller render={...}>`
 * boilerplate and each one would decide differently how to surface validation
 * errors. Wiring it once here means a field's error message always renders in
 * the same place, in the same style, announced the same way to a screen reader.
 */
export interface FormFieldProps<TValues extends FieldValues> extends Omit<
  TextInputProps,
  'value' | 'onChangeText' | 'onBlur' | 'error' | 'ref'
> {
  control: Control<TValues>;
  name: FieldPath<TValues>;
}

export function FormField<TValues extends FieldValues>({
  control,
  name,
  ...inputProps
}: FormFieldProps<TValues>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextInput
          {...inputProps}
          // RHF holds unknown-typed values; a text input can only render a
          // string, and an uncontrolled-to-controlled flip warns in React.
          value={field.value === undefined || field.value === null ? '' : String(field.value)}
          onChangeText={field.onChange}
          onBlur={field.onBlur}
          error={fieldState.error?.message}
        />
      )}
    />
  );
}
