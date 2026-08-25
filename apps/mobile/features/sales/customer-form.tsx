import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { Button, Card, Text } from '@/components/ui';
import { zodResolver } from '@/lib/validation';

import type { CustomerInput } from './api';
import { customerFormSchema, type CustomerFormValues } from './schemas';
import type { Customer } from './types';

export interface CustomerFormProps {
  /** Absent when creating. */
  customer?: Customer;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: CustomerInput) => void;
  onCancel: () => void;
}

function initialValues(customer: Customer | undefined): CustomerFormValues {
  return {
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    address: customer?.address ?? '',
    notes: customer?.notes ?? '',
  } as CustomerFormValues;
}

/**
 * Creating and editing a customer.
 *
 * ONE FORM for both, because the fields are identical and two would drift. What
 * differs is the button label and where the result goes, and both are props.
 *
 * ONLY THE NAME IS REQUIRED. A customer is often created mid-sale from whatever
 * the person at the counter is willing to give, and demanding a phone number
 * before a sale can be recorded would push people to skip the record entirely.
 *
 * `isActive` is deliberately absent. Deactivating is a separate, explicit action
 * on the detail screen — not something that can ride along in an edit meant to
 * fix a phone number.
 *
 * Validation here is UX only; the server re-validates every field.
 */
export function CustomerForm({
  customer,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  onCancel,
}: CustomerFormProps) {
  const { control, handleSubmit } = useForm<CustomerFormValues>({
    resolver: zodResolver(customerFormSchema),
    defaultValues: initialValues(customer),
    mode: 'onBlur',
  });

  function submit(values: CustomerFormValues): void {
    // Empty strings collapse to absent rather than being sent as "", so the
    // server stores nothing rather than an empty field.
    const input: CustomerInput = { name: values.name };
    if (values.phone !== undefined) input.phone = values.phone;
    if (values.email !== undefined) input.email = values.email;
    if (values.address !== undefined) input.address = values.address;
    if (values.notes !== undefined) input.notes = values.notes;

    onSubmit(input);
  }

  return (
    <View className="gap-5 px-gutter py-4">
      <View className="gap-4">
        <FormField
          control={control}
          name="name"
          label="Customer name"
          required
          placeholder="Priya Sharma"
          autoCapitalize="words"
        />

        <FormField
          control={control}
          name="phone"
          label="Phone"
          placeholder="+91 98200 12345"
          keyboardType="phone-pad"
        />

        <FormField
          control={control}
          name="email"
          label="Email"
          placeholder="priya@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
        />

        <FormField
          control={control}
          name="address"
          label="Address"
          placeholder="Street, city, postcode"
          multiline
        />

        <FormField
          control={control}
          name="notes"
          label="Notes"
          placeholder="Size preferences, anything worth remembering"
          multiline
        />
      </View>

      {/*
        Said out loud because two people called "Priya Sharma" is normal and the
        server deliberately allows it — otherwise somebody assumes a duplicate
        name was rejected and goes looking for a record that does not exist.
      */}
      <Text variant="caption" tone="subtle">
        Two customers may share a name. Phone numbers are the practical way to tell them apart.
      </Text>

      {errorMessage === null ? null : (
        <Card padding="md">
          <Text variant="bodySm" tone="destructive">
            {errorMessage}
          </Text>
        </Card>
      )}

      <View className="gap-2">
        <Button
          label={submitLabel}
          onPress={() => void handleSubmit(submit)()}
          loading={submitting}
          disabled={submitting}
          fullWidth
        />
        <Button label="Cancel" variant="ghost" onPress={onCancel} disabled={submitting} fullWidth />
      </View>
    </View>
  );
}
