import Ionicons from '@expo/vector-icons/Ionicons';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

import { Button, Pressable, Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { MAX_PRODUCT_PHOTOS, photoUploadMessage, uploadProductPhoto } from './photo-upload';
import type { ProductImageInput } from './types';

const THUMBNAIL_SIZE = 80;
const REMOVE_ICON_SIZE = 22;

/**
 * Square crop and moderate JPEG compression: product thumbnails are square
 * boxes, and a photo of a shoe does not need sensor resolution. Storage caps
 * the size again on arrival.
 */
const PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  allowsEditing: true,
  aspect: [1, 1],
  quality: 0.7,
};

const CAMERA_DENIED_MESSAGE = 'Camera access is off. Allow it in Settings to take product photos.';

export interface ProductPhotosFieldProps {
  value: ProductImageInput[];
  onChange: (images: ProductImageInput[]) => void;
  /** True while a photo is uploading, so the form can hold its submit. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Product photos: take one, pick one, remove one. Each photo is uploaded as
 * soon as it is chosen, so saving the product only sends URLs.
 *
 * ONE UPLOAD AT A TIME. The buttons and remove controls are disabled while a
 * photo is in flight, so the list cannot change underneath it and the result
 * is appended to the list it was started from.
 */
export function ProductPhotosField({ value, onChange, onBusyChange }: ProductPhotosFieldProps) {
  const colors = useThemeColors();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const full = value.length >= MAX_PRODUCT_PHOTOS;
  const locked = uploading || full;

  const setBusy = (busy: boolean): void => {
    setUploading(busy);
    onBusyChange?.(busy);
  };

  const addFrom = async (source: 'camera' | 'library'): Promise<void> => {
    setError(null);

    if (source === 'camera') {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setError(CAMERA_DENIED_MESSAGE);
        return;
      }
    }

    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync(PICKER_OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(PICKER_OPTIONS);
    const asset = result.canceled ? undefined : result.assets[0];
    if (asset === undefined) return;

    setBusy(true);
    try {
      const image = await uploadProductPhoto(asset);
      onChange([...value, image]);
    } catch (uploadError: unknown) {
      setError(photoUploadMessage(uploadError));
    } finally {
      setBusy(false);
    }
  };

  const remove = (url: string): void => {
    onChange(value.filter((image) => image.url !== url));
  };

  return (
    <View className="gap-3">
      {value.length === 0 && !uploading ? (
        <Text variant="bodySm" tone="muted">
          Optional. A photo makes the article easy to recognise in lists and at the counter.
        </Text>
      ) : (
        <View className="flex-row flex-wrap gap-3">
          {value.map((image, index) => (
            <View key={image.url}>
              <Image
                source={{ uri: image.url }}
                resizeMode="cover"
                accessibilityLabel={index === 0 ? 'Product photo, thumbnail' : 'Product photo'}
                style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, borderRadius: 8 }}
                className="bg-surface-secondary"
              />
              <Pressable
                onPress={() => remove(image.url)}
                disabled={uploading}
                accessibilityRole="button"
                accessibilityLabel={`Remove photo ${String(index + 1)}`}
                hitSlop={8}
                className="absolute -right-2 -top-2 rounded-full bg-surface active:opacity-60"
              >
                <Ionicons name="close-circle" size={REMOVE_ICON_SIZE} color={colors.subtle} />
              </Pressable>
            </View>
          ))}
          {uploading ? (
            <View
              style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
              className="items-center justify-center rounded-sm bg-surface-secondary"
              accessibilityLabel="Uploading photo"
            >
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : null}
        </View>
      )}

      {value.length > 1 ? (
        <Text variant="caption" tone="subtle">
          The first photo is the thumbnail.
        </Text>
      ) : null}

      {error === null ? null : (
        <Text variant="bodySm" tone="destructive" accessibilityRole="alert">
          {error}
        </Text>
      )}

      <View className="flex-row gap-3">
        <View className="flex-1">
          <Button
            label="Take photo"
            variant="outline"
            fullWidth
            leftIcon="camera-outline"
            disabled={locked}
            onPress={() => {
              void addFrom('camera');
            }}
          />
        </View>
        <View className="flex-1">
          <Button
            label="Gallery"
            variant="outline"
            fullWidth
            leftIcon="images-outline"
            disabled={locked}
            onPress={() => {
              void addFrom('library');
            }}
          />
        </View>
      </View>

      {full ? (
        <Text variant="caption" tone="subtle">
          {`Up to ${String(MAX_PRODUCT_PHOTOS)} photos per product.`}
        </Text>
      ) : null}
    </View>
  );
}
