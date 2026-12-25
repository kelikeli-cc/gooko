// Conversation-scoped image gallery registry: combines an optional data-derived `catalog` (so images
// not mounted, inside folded steps, stay reachable in the Lightbox) with mounted `ChatImage` DOM instances (keyed by
// per-mount `instanceId` so duplicate `media:<id>` occurrences never overwrite or unregister each other).
import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GookoClient } from "../client.ts";
import { type GalleryMergeLiveItem, mergeGalleryItems } from "../views/conversation/galleryCatalog.ts";
import { ImageLightbox, type LightboxImage } from "./LazyImageLightbox.tsx";

export interface RegisteredGalleryImage extends LightboxImage {
  readonly element: HTMLElement | null;
}

interface ImageGalleryContextValue {
  register(entry: RegisteredGalleryImage, instanceId: string): void;
  unregister(id: string, instanceId: string): void;
  open(id: string, instanceId?: string): void;
}

const ImageGalleryContext = createContext<ImageGalleryContextValue | null>(null);

export function useImageGallery(): ImageGalleryContextValue | null {
  return useContext(ImageGalleryContext);
}

function compareDomElements(a: unknown, b: unknown): number {
  const elA = a as HTMLElement | null;
  const elB = b as HTMLElement | null;
  if (elA === elB) return 0;
  if (!elA) return 1;
  if (!elB) return -1;
  const pos = elA.compareDocumentPosition(elB);
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

/** On the page and in reach: what a closed `Fold` holds is neither seen nor focused. */
const reachable = (element: HTMLElement | null): boolean => Boolean(element?.isConnected && !element.closest("[inert]"));

function pickLiveInstance(
  instances: ReadonlyMap<string, RegisteredGalleryImage> | undefined,
  preferredInstanceId?: string,
): RegisteredGalleryImage | undefined {
  if (!instances || instances.size === 0) return undefined;
  if (preferredInstanceId) {
    const preferred = instances.get(preferredInstanceId);
    if (preferred && reachable(preferred.element)) return preferred;
  }
  let fallback: RegisteredGalleryImage | undefined;
  for (const inst of instances.values()) {
    if (reachable(inst.element)) return inst;
    fallback ??= inst;
  }
  return fallback;
}

function stripElement(entry: RegisteredGalleryImage): LightboxImage {
  const { element: _el, ...rest } = entry;
  return rest;
}

export function ImageGalleryProvider({
  client,
  catalog,
  children,
}: {
  client: GookoClient;
  /** Optional ordered image list derived from all loaded conversation items so images in folded steps stay browsable. */
  catalog?: readonly LightboxImage[];
  children: ReactNode;
}) {
  // Nested map: `galleryId -> Map<instanceId, RegisteredGalleryImage>` so multiple mounts of the same `media:<id>` coexist safely.
  const registryRef = useRef(new Map<string, Map<string, RegisteredGalleryImage>>());
  const catalogRef = useRef<readonly LightboxImage[] | undefined>(catalog);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const activeInstanceRef = useRef<{ id: string; instanceId?: string } | null>(null);
  const openerElementRef = useRef<HTMLElement | null>(null);
  const activeSnapshotRef = useRef<LightboxImage | null>(null);
  const activeFromCatalogRef = useRef(false);
  const [revision, setRevision] = useState(0);

  useLayoutEffect(() => {
    activeIdRef.current = activeId;
    catalogRef.current = catalog;
  }, [activeId, catalog]);

  const inCatalog = useCallback((id: string) => Boolean(catalogRef.current?.some((item) => item.id === id)), []);
  const hasRegistered = useCallback((id: string) => {
    const bucket = registryRef.current.get(id);
    return Boolean(bucket && bucket.size > 0);
  }, []);

  const register = useCallback((entry: RegisteredGalleryImage, instanceId: string) => {
    let bucket = registryRef.current.get(entry.id);
    if (!bucket) {
      bucket = new Map();
      registryRef.current.set(entry.id, bucket);
    }
    bucket.set(instanceId, entry);
    if (activeIdRef.current !== null) setRevision((r) => r + 1);
  }, []);

  const unregister = useCallback((id: string, instanceId: string) => {
    const bucket = registryRef.current.get(id);
    if (!bucket?.delete(instanceId)) return;
    if (bucket.size === 0) registryRef.current.delete(id);
    if (activeIdRef.current !== null) setRevision((r) => r + 1);
  }, []);

  // Reconcile if a catalog-backed active image was removed from `catalog` (e.g. exiting anchor mode or switching window)
  // while keeping non-catalog active images pinned via `activeSnapshotRef` so an image unmounting (its steps folded) never closes the Lightbox.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision signals registryRef mutations while open
  useEffect(() => {
    if (activeId === null) return;
    if (hasRegistered(activeId) || inCatalog(activeId)) return;
    if (activeSnapshotRef.current?.id === activeId && !activeFromCatalogRef.current) return;
    const firstRemaining = catalogRef.current?.[0]?.id ?? registryRef.current.keys().next().value ?? null;
    activeSnapshotRef.current = null;
    activeFromCatalogRef.current = Boolean(firstRemaining && inCatalog(firstRemaining));
    setActiveId(firstRemaining);
  }, [activeId, revision, catalog, hasRegistered, inCatalog]);

  const open = useCallback((id: string, instanceId?: string) => {
    const live = pickLiveInstance(registryRef.current.get(id), instanceId);
    const fromCatalog = catalogRef.current?.find((item) => item.id === id);
    if (!live && !fromCatalog) return;
    activeInstanceRef.current = { id, instanceId };
    openerElementRef.current = live?.element?.isConnected ? live.element : null;
    activeSnapshotRef.current = live ? stripElement(live) : (fromCatalog ?? null);
    activeFromCatalogRef.current = Boolean(fromCatalog);
    setActiveId(id);
    setRevision((r) => r + 1);
  }, []);

  const originOf = useCallback((id: string) => {
    const preferred = activeInstanceRef.current?.id === id ? activeInstanceRef.current.instanceId : undefined;
    const live = pickLiveInstance(registryRef.current.get(id), preferred);
    return live && reachable(live.element) ? live.element : null;
  }, []);

  const ctx = useMemo<ImageGalleryContextValue>(() => ({ register, unregister, open }), [register, unregister, open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: revision triggers recomputation from registryRef while lightbox is open
  const items = useMemo<LightboxImage[]>(() => {
    if (activeId === null) return [];
    const liveById = new Map<string, GalleryMergeLiveItem>();
    for (const [id, bucket] of registryRef.current) {
      const preferred = activeInstanceRef.current?.id === id ? activeInstanceRef.current.instanceId : undefined;
      const chosen = pickLiveInstance(bucket, preferred);
      if (!chosen) continue;
      const { element, ...plain } = chosen;
      liveById.set(id, { ...plain, sortKey: element });
    }
    const snapshot = activeSnapshotRef.current?.id === activeId ? activeSnapshotRef.current : undefined;
    return mergeGalleryItems(catalog, liveById, compareDomElements, snapshot);
  }, [activeId, revision, catalog]);

  const handleActiveIdChange = useCallback(
    (nextId: string) => {
      const nextItem = items.find((item) => item.id === nextId);
      activeSnapshotRef.current = nextItem ?? null;
      activeFromCatalogRef.current = inCatalog(nextId);
      setActiveId(nextId);
    },
    [items, inCatalog],
  );

  const handleOpenChange = useCallback((next: boolean) => {
    if (next) return;
    const closingId = activeIdRef.current;
    const preferred = closingId && activeInstanceRef.current?.id === closingId ? activeInstanceRef.current.instanceId : undefined;
    const openerFallback = openerElementRef.current;
    activeInstanceRef.current = null;
    openerElementRef.current = null;
    activeSnapshotRef.current = null;
    setActiveId(null);
    const closingEl = closingId ? pickLiveInstance(registryRef.current.get(closingId), preferred)?.element : null;
    const target = [closingEl, openerFallback].find((el) => el && reachable(el));
    if (target) {
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
    }
  }, []);

  return (
    <ImageGalleryContext value={ctx}>
      {children}
      {activeId !== null && items.length > 0 && (
        <ImageLightbox
          open
          onOpenChange={handleOpenChange}
          client={client}
          items={items}
          activeId={activeId}
          onActiveIdChange={handleActiveIdChange}
          origin={originOf}
          restoresFocus={false}
        />
      )}
    </ImageGalleryContext>
  );
}
