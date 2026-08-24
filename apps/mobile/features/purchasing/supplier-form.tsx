import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { Button, Card, Text } from '@/components/ui';
import { zodResolver } from '@/lib/validation';

import { supplierFormSchema, type SupplierFormValues } from './schemas';
import type { SupplierInput } from './api';
import type { Supplier } from './types';

export interface SupplierFormProps {
  /** Absent when creating. */
  supplier?: Supplier;
  submitLabel: string;
  submitting: boolean;
  errorMessage: string | null;
  onSubmit: (input: SupplierInput) => void;
  onCancel: () => void;
}

function initialValues(supplier: Supplier | undefined): SupplierFormValues {
  return {
    name: supplier?.name ?? '',
    contactPerson: supplier?.contactPerson ?? '',
    phone: supplier?.phone ?? '',
    email: supplier?.email ?? '',
    address: supplier?.address ?? '',
    notes: supplier?.notes ?? '',
  } as SupplierFormValues;
}

/**
 * Creating and editing a supplier.
 *
 * ONE FORM for both, because the fields are identical and two would drift. What
 * differs is the button label and where the result goes, and both are props.
 *
 * `isActive` is deliberately absent. Deactivating is a separate, explicit action
 * on the detail screen — not something that can ride along in an edit meant to
 * fix a phone number.
 *
 * Validation here is UX only; the server re-validates every field.
 */
export function SupplierForm({
  supplier,
  submitLabel,
  submitting,
  errorMessage,
  onSubmit,
  onCancel,
}: SupplierFormProps) {
  const { control, handleSubmit } = useForm<SupplierFormValues>({
    resolver: zodResolver(supplierFormSchema),
    defaultValues: initialValues(supplier),
    mode: 'onBlur',
  });

  function submit(values: SupplierFormValues): void {
    // Empty strings collapse to absent rather than being sent as "", so the
    // server stores nothing rather than an empty field.
    const input: SupplierInput = { name: values.name };
    if (values.contactPerson !== undefined) input.contactPerson = values.contactPerson;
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
          label="Supplier name"
          required
          placeholder="ABC Footwear Distributors"
          autoCapitalize="words"
        />

        <FormField
          control={control}
          name="contactPerson"
          label="Contact person"
          placeholder="Ravi Menon"
          autoCapitalize="words"
        />

        <FormField
          control={control}
          name="phone"
          label="Phone"
          placeholder="+91 22 2456 7890"
          keyboardType="phone-pad"
        />

        <FormField
          control={control}
          name="email"
          label="Email"
          placeholder="orders@supplier.example"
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
          placeholder="Payment terms, delivery days"
          multiline
        />
      </View>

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
