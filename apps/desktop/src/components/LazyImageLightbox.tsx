// Lazy-loaded wrapper around ImageLightbox so the 795-line lightbox + dock/motion/actions stay out of the startup bundle.
import { type ComponentProps, lazy, Suspense } from "react";
import type { ImageLightbox as ImageLightboxType, LightboxImage } from "./ImageLightbox.tsx";

export type { LightboxImage };

const LazyLightbox = lazy(() => import("./ImageLightbox.tsx").then((m) => ({ default: m.ImageLightbox })));

export function ImageLightbox(props: ComponentProps<typeof ImageLightboxType>) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <LazyLightbox {...props} />
    </Suspense>
  );
}
