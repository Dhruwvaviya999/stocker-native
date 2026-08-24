import { useLocalSearchParams, useRouter } from 'expo-router';

import { ErrorState } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import {
  isOperationKind,
  OPERATION_CONFIG,
  StockOperationForm,
  type InventoryLocation,
} from '@/features/inventory';

function isLocation(value: string | undefined): value is InventoryLocation {
  return value === 'SHOP' || value === 'GODOWN';
}

/**
 * Every stock operation, on one route.
 *
 * `?kind=stock-in&variantId=...&location=SHOP` rather than five sibling files,
 * because the five screens differ only in the data `OPERATION_CONFIG` holds —
 * and five copies of a confirmation summary is five places for it to drift.
 *
 * A route parameter is untrusted input like any other: `kind` is validated
 * against the closed set before it indexes anything, so a hand-typed deep link
 * cannot produce a screen with an undefined config.
 */
export default function StockOperationScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    kind: string;
    variantId: string;
    location?: string;
  }>();

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into this screen has nothing to go back to.
    router.replace('/inventory');
  };

  if (!isOperationKind(params.kind) || params.variantId === undefined || params.variantId === '') {
    return (
      <Screen>
        <Header title="Stock" onBack={goBack} />
        <ErrorState
          title="That link is not valid"
          description="This stock operation could not be opened. Go back and try again from the item."
        />
      </Screen>
    );
  }

  const config = OPERATION_CONFIG[params.kind];

  return (
    <Screen scroll keyboardAvoiding>
      <Header title={config.title} onBack={goBack} />
      <StockOperationForm
        kind={params.kind}
        variantId={params.variantId}
        {...(isLocation(params.location) ? { initialLocation: params.location } : {})}
        onDone={goBack}
      />
    </Screen>
  );
}
