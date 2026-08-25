import { useForm } from 'react-hook-form';
import { View } from 'react-native';

import { FormField } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { Button, Text } from '@/components/ui';
import { z, zodResolver } from '@/lib/validation';

import { BARCODE_MESSAGE, BARCODE_PATTERN } from '@/features/catalog';

/**
 * Typing a barcode instead of scanning it.
 *
 * NOT A CONVENIENCE. It is the path that works when the camera does not, and
 * the list of ways a camera does not work at a counter is long: a torn or
 * scuffed label, a curved bottle, glare off a laminated box, a lens somebody
 * covered with a sticker, a phone whose camera permission is refused by policy,
 * and a person who reads the digits faster than they can aim. It is also the
 * only route into the scanner for somebody using a screen reader, since a
 * viewfinder announces nothing.
 *
 * For that reason it is offered in EVERY state the scanner can be in, including
 * "permission denied" and "camera unavailable" — never only as a fallback shown
 * after something has already gone wrong.
 *
 * IT REUSES THE SAME LOOKUP. There is no second resolution path; `onSubmit`
 * hands a raw string to exactly the code that handles a camera detection, so a
 * typed barcode and a scanned one cannot diverge.
 */

const manualBarcodeSchema = z.object({
  // The SAME pattern the catalog validates against and the server enforces.
  // A third opinion here would either refuse codes the catalog holds or send
  // codes the server rejects.
  barcode: z
    .string({ error: 'Enter a barcode.' })
    .trim()
    .min(1, { error: 'Enter a barcode.' })
    .refine((value) => BARCODE_PATTERN.test(value), {
      error: BARCODE_MESSAGE,
    }),
});

type ManualBarcodeValues = z.infer<typeof manualBarcodeSchema>;

export interface ManualBarcodeEntryProps {
  visible: boolean;
  onClose: () => void;
  /** Handed the raw string. Validation has passed, normalisation has not run. */
  onSubmit: (barcode: string) => void;
  submitting?: boolean;
}

export function ManualBarcodeEntry({
  visible,
  onClose,
  onSubmit,
  submitting = false,
}: ManualBarcodeEntryProps) {
  const { control, handleSubmit, reset } = useForm<ManualBarcodeValues>({
    resolver: zodResolver(manualBarcodeSchema),
    defaultValues: { barcode: '' },
    mode: 'onSubmit',
  });

  function close(): void {
    reset({ barcode: '' });
    onClose();
  }

  return (
    <BottomSheet visible={visible} onClose={close} title="Enter barcode">
      <View className="gap-4 pb-2">
        <Text variant="bodySm" tone="muted">
          Type the digits printed under the barcode. This finds the same product
          the camera would.
        </Text>

        <FormField
          control={control}
          name="barcode"
          label="Barcode"
          required
          placeholder="8901234567890"
          // `number-pad` and not `numeric`: the app's barcode rule is digits
          // only, and a decimal point or a minus sign on the keypad is an
          // invitation to type something that can only be rejected.
          keyboardType="number-pad"
          inputMode="numeric"
          autoFocus
          autoCorrect={false}
          // Submitting from the keyboard matters here more than usual — the
          // person is holding a box in the other hand.
          returnKeyType="search"
          onSubmitEditing={() => {
            void handleSubmit((values) => {
              onSubmit(values.barcode);
            })();
          }}
          hint="6 to 64 digits"
        />

        <View className="gap-2">
          <Button
            label="Find product"
            fullWidth
            loading={submitting}
            disabled={submitting}
            onPress={() => {
              void handleSubmit((values) => {
                onSubmit(values.barcode);
              })();
            }}
          />
          <Button
            label="Cancel"
            variant="ghost"
            fullWidth
            disabled={submitting}
            onPress={close}
          />
        </View>
      </View>
    </BottomSheet>
  );
}
