import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { ErrorState, LoadingState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
import {
  formatMovementTime,
  getStockErrorMessage,
  LOCATION_LABEL,
  productLabel,
  productSubLabel,
  useTransfer,
} from '@/features/inventory';
import { cn } from '@/lib/cn';

/**
 * One transfer record: the number to quote, which way, who, when, and every
 * line. Read-only: a transfer is corrected by another transfer, never edited.
 */
export default function TransferDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useTransfer(id);
  const transfer = query.data;

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/inventory/transfers');
  };

  /*
   * A record on hand is shown even when a refresh of it has since failed. A
   * transfer is never edited, so what is cached (often the POST's own answer,
   * seeded by the form) is still exactly what was recorded. Loading and the
   * error are only for having nothing to show.
   */
  if (transfer === undefined && query.isPending) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Transfer" onBack={goBack} />
        <LoadingState label="Loading transfer" />
      </Screen>
    );
  }

  if (transfer === undefined) {
    return (
      <Screen padded edges={['top', 'bottom']}>
        <Header title="Transfer" onBack={goBack} />
        <ErrorState
          title="Couldn't load this transfer"
          description={getStockErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      </Screen>
    );
  }

  const from = LOCATION_LABEL[transfer.fromLocation];
  const to = LOCATION_LABEL[transfer.toLocation];

  return (
    <Screen scroll padded edges={['top', 'bottom']}>
      <Header title={transfer.transferNumber} subtitle={`${from} → ${to}`} onBack={goBack} />

      <View className="gap-4 py-4">
        <Card padding="md" className="gap-2">
          <Text variant="title" weight="semibold">
            {`${String(transfer.totalQuantity)} units`}
          </Text>
          <Text variant="bodySm" tone="muted">
            {`${String(transfer.lines.length)} ${transfer.lines.length === 1 ? 'item' : 'items'} · ${from} → ${to}`}
          </Text>
          <Text variant="bodySm" tone="muted">
            {`${transfer.transferredBy?.name ?? 'Unknown user'} · ${formatMovementTime(transfer.createdAt)}`}
          </Text>
          {transfer.reason !== undefined && transfer.reason !== '' ? (
            <Text variant="bodySm" tone="muted" className="italic">
              {transfer.reason}
            </Text>
          ) : null}
        </Card>

        <Text variant="label" tone="muted" weight="semibold" className="uppercase">
          Items
        </Text>
        <Card variant="outlined" padding="none" className="overflow-hidden">
          {transfer.lines.map((line, index) => {
            const subLabel = productSubLabel(line.product);
            return (
              <View
                key={`${line.product?.variantId ?? 'unknown'}-${String(index)}`}
                accessible
                accessibilityLabel={`${productLabel(line.product)}, ${String(line.quantity)}`}
                className={cn(
                  'flex-row items-center gap-3 px-4 py-3',
                  index > 0 && 'border-t border-border',
                )}
              >
                <View className="flex-1 gap-0.5">
                  <Text variant="body" weight="medium" numberOfLines={2}>
                    {productLabel(line.product)}
                  </Text>
                  {subLabel === '' ? null : (
                    <Text variant="caption" tone="subtle" numberOfLines={1}>
                      {subLabel}
                    </Text>
                  )}
                </View>
                <Text variant="body" weight="semibold" tone="primary">
                  {line.quantity}
                </Text>
              </View>
            );
          })}
        </Card>
      </View>
    </Screen>
  );
}
