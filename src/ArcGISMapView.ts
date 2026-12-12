import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  toRaw,
  watch,
  type PropType,
} from 'vue';
import '@arcgis/core/assets/esri/themes/light/main.css';
import Attribution from '@arcgis/core/widgets/Attribution';
import Zoom from '@arcgis/core/widgets/Zoom';
import {
  MapViewScope,
  MarkerAnimationLayer,
  MapAttributionOverlay,
  InfoBubbleOverlay,
  createMapContextValue,
  mapViewBaseProps,
  provideMapContext,
  provideMapServiceRegistry,
  provideMapViewScope,
  type DefaultSlot,
  type InfoBubbleEntry,
  type MapViewBaseProps,
  type SdkComponent,
} from '@mapconductor/js-sdk-vue';
import {
  useMapViewStyle,
  useCameraRestriction,
  useMapUISettings,
  usePolylineTilingOptions,
  useCircleTilingOptions,
  useMarkerRenderingSupport,
} from '@mapconductor/js-sdk-vue/internal';
import {
  mapViewStateInternal,
  RasterTilePreferenceKey,
  markerIconExtentPx,
  type GeoRectBounds,
  type MarkerTilingOptions,
  type PolylineTilingOptions,
  type CircleTilingOptions,
  type MapCameraPosition,
  type GeoPoint,
  type OverlayCollector,
  type MarkerAnimationOverlayEntry,
  type MapViewControllerInterface,
} from '@mapconductor/js-sdk-core';
import {
  ArcGISMapProvider,
  type ArcGISConfig,
  type ArcGISMapViewController,
  type ArcGISMapViewStateInterface,
} from '@mapconductor/js-for-arcgis';

/**
 * Props of `<ArcGISMapView>` / `<ArcGISMapView2D>`. Same names and meaning as
 * react-for-arcgis's `ArcGISMapViewProps`, except that `class` and `style`
 * (attributes) go on the outer element (as `className` / `style` do in
 * React), and the children are the default slot.
 */
export interface ArcGISMapViewProps extends MapViewBaseProps<ArcGISMapViewStateInterface> {
  markerTilingOptions?: MarkerTilingOptions;
  /**
   * When to draw polylines as raster tiles ({@link PolylineTilingOptions.Default} if omitted).
   * Read when the map is created; a later value applies from the next time the polylines are
   * handed to the map.
   */
  polylineTilingOptions?: PolylineTilingOptions;
  /**
   * When to draw circles as raster tiles ({@link CircleTilingOptions.Default} if omitted).
   * Read when the map is created; a later value applies from the next time the circles are
   * handed to the map.
   */
  circleTilingOptions?: CircleTilingOptions;
  minZoom?: number;
  maxZoom?: number;
  /** Restricts panning/zooming so the viewport cannot leave this rectangle. */
  restrictBounds?: GeoRectBounds;
  onError?: (error: Error) => void;
}

const MISSING_API_KEY_MESSAGE =
  'ArcGIS API key is required. Set arcGISMapViewState.apiKey via useArcGISViewState({ apiKey }).';

const ARCGIS_VIEW_ROOT_STYLE_ID = 'mapconductor-arcgis-view-root-style';

function ensureArcGISViewRootStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(ARCGIS_VIEW_ROOT_STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = ARCGIS_VIEW_ROOT_STYLE_ID;
  style.textContent = `
.esri-view .esri-view-root {
  flex: unset;
  height: 100%;
}
/*
  2D は tilt を「地図コンテナごと CSS で傾ける」方式で表現するため、view.ui の中にある
  Esri 標準 UI（ズーム・帰属表示）は一緒に潰れ、200% に広げたぶん画面外へも出てしまう。
  同じウィジェットを変換の外側へ別途マウントしているので、内側の既定 UI は隠す。
  （view.ui.components = [] / view.ui.remove() は既に生成済みのウィジェットを
  取り除いてくれないため、CSS で確実に消す。）
*/
.mapconductor-arcgis-2d-plane .esri-ui {
  display: none;
}
`;
  document.head.appendChild(style);
}

/**
 * Port of react-for-arcgis's `ArcGISMapView`. The map and its controller come
 * from js-for-arcgis; this file only wires them to Vue: the same steps in the
 * same order as the React view, with effects as watchers and the context as
 * provide/inject. React's `useSceneView` prop is fixed per component here:
 * `<ArcGISMapView>` is the 3D SceneView, `<ArcGISMapView2D>` the 2D MapView.
 */
function defineArcGISMapView(name: string, useSceneView: boolean) {
  return defineComponent({
    name,
    props: {
      ...mapViewBaseProps<ArcGISMapViewStateInterface>(),
      markerTilingOptions: Object as PropType<MarkerTilingOptions>,
      polylineTilingOptions: Object as PropType<PolylineTilingOptions>,
      circleTilingOptions: Object as PropType<CircleTilingOptions>,
      minZoom: Number,
      maxZoom: Number,
      restrictBounds: Object as PropType<GeoRectBounds>,
      onError: Function as PropType<(error: Error) => void>,
    },
    setup(props, { slots }) {
      // The view owns its state for its lifetime, as the React view's mount
      // effect does. Unwrapped: the controller and listeners need the object.
      const state = toRaw(props.state);

      const container = ref<HTMLDivElement | null>(null);
      /** 変換の外側に置く Esri ウィジェットのマウント先（2D のみ使う）。 */
      const zoomNode = ref<HTMLDivElement | null>(null);
      const attributionNode = ref<HTMLDivElement | null>(null);
      const provider = new ArcGISMapProvider();
      const scope = new MapViewScope();
      const controller = shallowRef<MapViewControllerInterface | null>(null);
      const typedController = shallowRef<ArcGISMapViewController | null>(null);
      const bubbleEntries = shallowRef<InfoBubbleEntry[]>([]);
      const animationEntries = shallowRef<MarkerAnimationOverlayEntry[]>([]);
      const cameraTick = shallowRef(0);
      // 2D `MapView` はカメラピッチを持てないので、地図コンテナ自体を CSS `rotateX` で傾けて
      // 遠近を作る（vue-for-leaflet / vue-for-openlayers と同じ方式）。負 tilt は
      // `ArcGIS2DTiltEmulation` が中心の前進で表現するので、描画角度は常に絶対値。
      const visualTilt = shallowRef(0);
      const initializationError = shallowRef<Error | null>(null);
      const missingApiKey = !state.apiKey?.trim();
      const bridgeUnsubs: (() => void)[] = [];
      let destroyed = false;

      const context = createMapContextValue({ controller: null, isReady: false, isLoaded: false, state });
      provideMapContext(context);
      provideMapViewScope(scope);
      provideMapServiceRegistry(state.serviceRegistry);

      // 地図の見た目。何が起きるかはこのバックエンドが宣言した能力で決まるので、
      // ここにプロバイダ固有の分岐は無い。android-sdk の `MapViewStyleEffect`、
      // ios-sdk の `MapViewStyleHost` と同じ役目。
      useMapViewStyle(state, controller, () => props.mapStyle, () => props.onStyleDiagnostics);

      onMounted(() => {
        ensureArcGISViewRootStyle();

        if (!container.value) return;

        const resolvedApiKey = state.apiKey?.trim();
        if (!resolvedApiKey) {
          const error = new Error(MISSING_API_KEY_MESSAGE);
          initializationError.value = error;
          props.onError?.(error);
          return;
        }

        const config: ArcGISConfig = {
          container: container.value,
          initCameraPosition: state.cameraPosition,
          mapDesignType: state.mapDesignType,
          markerTilingOptions: props.markerTilingOptions,
          polylineTilingOptions: props.polylineTilingOptions,
          circleTilingOptions: props.circleTilingOptions,
          apiKey: resolvedApiKey,
          useSceneView,
          minZoom: props.minZoom,
          maxZoom: props.maxZoom,
          restrictBounds: props.restrictBounds,
        };

        provider
          .initialize(config)
          .then((ctrl) => {
            if (destroyed) return;

            mapViewStateInternal(state).setController(ctrl);
            // A design change redraws what the camera overlays read from the design
            // (its attribution), as a camera change does.
            mapViewStateInternal(state).setMapDesignTypeChangeListener(() => { cameraTick.value++; });
            mapViewStateInternal(state).setCameraPositionChangeListener(() => {
              cameraTick.value++;
            });
            controller.value = ctrl;
            context.controller = ctrl;
            const typed = ctrl as ArcGISMapViewController;
            typedController.value = typed;
            typed.onVisualTiltChanged = (tilt) => { visualTilt.value = tilt; };

            ctrl.setCameraMoveStartListener((camera: MapCameraPosition) => {
              mapViewStateInternal(state).updateCameraPosition(camera);
              props.onCameraMoveStart?.(camera);
            });
            ctrl.setCameraMoveListener((camera: MapCameraPosition) => {
              mapViewStateInternal(state).updateCameraPosition(camera);
              props.onCameraMove?.(camera);
              cameraTick.value++;
            });
            ctrl.setCameraMoveEndListener((camera: MapCameraPosition) => {
              mapViewStateInternal(state).updateCameraPosition(camera);
              props.onCameraMoveEnd?.(camera);
              cameraTick.value++;
            });
            ctrl.setMapClickListener((point: GeoPoint) => props.onMapClick?.(point));
            ctrl.setMapLongClickListener((point: GeoPoint) => props.onMapLongClick?.(point));
            ctrl.setMapInitializedListener(() => {
              const initialCamera = typedController.value?.getCameraPosition() ?? null;
              // 地図が出来た時点の実カメラ（visibleRegion 込み）を state へ流し込む。
              if (initialCamera) mapViewStateInternal(state).updateCameraPosition(initialCamera);
              context.isLoaded = true;
              props.onMapLoaded?.(state);
              cameraTick.value++;
            });

            const registry = scope.buildRegistry();
            for (const overlay of registry.getAll()) {
              bridgeUnsubs.push(overlay.subscribe((data) => {
                overlay.render(data, ctrl).catch(console.error);
              }));
            }

            bridgeUnsubs.push(scope.bubbleCollector.subscribe((map) => {
              bubbleEntries.value = Array.from(map.values());
            }));

            typed.setMarkerAnimationOverlayHost(scope.markerAnimationStore.start);
            bridgeUnsubs.push(() => typedController.value?.setMarkerAnimationOverlayHost(null));
            bridgeUnsubs.push(scope.markerAnimationStore.subscribe((entries) => {
              animationEntries.value = entries;
            }));

            const c = ctrl as unknown as Record<string, (s: never) => unknown>;
            const setupUpdateHandler = <S extends { id: string }>(
              collector: OverlayCollector<S>,
              hasMethod: string,
              updateMethod: string,
              onUpdated?: () => void,
            ) => {
              collector.setUpdateHandler((overlayState) => {
                if ((c[hasMethod] as (s: S) => boolean)?.(overlayState)) {
                  void (c[updateMethod] as (s: S) => Promise<void>)?.(overlayState);
                  onUpdated?.();
                }
              });
              bridgeUnsubs.push(() => collector.setUpdateHandler(null));
            };

            setupUpdateHandler(scope.markerCollector, 'hasMarker', 'updateMarker', () => { cameraTick.value++; });
            setupUpdateHandler(scope.circleCollector, 'hasCircle', 'updateCircle');
            setupUpdateHandler(scope.polylineCollector, 'hasPolyline', 'updatePolyline');
            setupUpdateHandler(scope.polygonCollector, 'hasPolygon', 'updatePolygon');
            setupUpdateHandler(scope.groundImageCollector, 'hasGroundImage', 'updateGroundImage');
            setupUpdateHandler(scope.rasterLayerCollector, 'hasRasterLayer', 'updateRasterLayer');

            context.isReady = true;
          })
          .catch((error) => {
            if (destroyed) return;
            console.error('Failed to initialize ArcGIS:', error);
            const failure = error instanceof Error ? error : new Error(String(error));
            initializationError.value = failure;
            props.onError?.(failure);
          });
      });

      onBeforeUnmount(() => {
        destroyed = true;
        mapViewStateInternal(state).setMapDesignTypeChangeListener(null);
        mapViewStateInternal(state).setCameraPositionChangeListener(null);
        mapViewStateInternal(state).setController(null);
        typedController.value = null;
        bridgeUnsubs.forEach((unsub) => unsub());
        bridgeUnsubs.length = 0;
        provider.destroy();
        // Design changes are applied live via the controller (see the state's
        // mapDesignType setter -> controller.setMapDesignType), so the map is
        // never torn down for a design change.
      });

      useMapUISettings(state, controller);
      usePolylineTilingOptions(controller, () => props.polylineTilingOptions);
      useCircleTilingOptions(controller, () => props.circleTilingOptions);
      // マップ生成時 config だけでなく、prop の変化にも追随させる（android-sdk 相当）。
      useCameraRestriction(controller, () => ({
        cameraRestriction: props.cameraRestriction,
        restrictBounds: props.restrictBounds,
        minZoom: props.minZoom,
        maxZoom: props.maxZoom,
      }));

      // マーカー描画 capability をこのマップのサービスレジストリへ登録する。
      // marker-clustering などの拡張がここから解決する。
      useMarkerRenderingSupport(state, scope, controller);

      // 3D SceneView は「タイルは 256px」という前提でレベルを選ぶ。512px のタイルを
      // 渡すと 1 段深いレベルを 4 倍の枚数で引く（Android 実機・統一ズーム 12 で
      // 2D は z=11、3D は z=12）。絵は正しいので気づきにくいぶん、宣言しておく。
      // 2D は好みが無いので登録しない — 供給側の既定（512）のほうが安い。
      if (useSceneView) {
        onMounted(() => {
          state.serviceRegistry.put(RasterTilePreferenceKey, { preferredTileSize: 256 });
        });
        onBeforeUnmount(() => {
          state.serviceRegistry.remove(RasterTilePreferenceKey);
        });
      }

      // 3D（SceneView）はカメラが実際に傾くので変換しない。2D のみ絶対値で傾ける。
      const tiltPlane = computed(() => (useSceneView ? 0 : Math.min(Math.abs(visualTilt.value), 60)));

      // Esri 標準の UI（ズーム・帰属表示）は `view.ui` = 地図コンテナの中に置かれるため、
      // そのままだと傾けた平面と一緒に潰れ、200% に広がったぶん画面外へも出てしまう。
      // 同じウィジェットを**変換の外側のコンテナへ直接マウント**し直す
      // （`container` を指定する Esri 公式の使い方）。見た目と挙動はそのままに、傾きの
      // 影響だけを外せる。帰属表示は Esri の利用条件で必須なので必ず出す。
      watch(() => context.isReady, (isReady, _old, onCleanup) => {
        const view = typedController.value?.holder.map;
        if (!view || view.type !== '2d' || !isReady) return;
        const zoomEl = zoomNode.value;
        const attributionEl = attributionNode.value;
        if (!zoomEl || !attributionEl) return;

        const zoom = new Zoom({ view, container: zoomEl });
        const attribution = new Attribution({ view, container: attributionEl });
        onCleanup(() => {
          zoom.destroy();
          attribution.destroy();
        });
      }, { flush: 'post' });

      // Everything that moves with the camera, in a component of its own: the
      // React view re-renders as a whole on every camera tick, children
      // included. Here only this part does, and the app's slot is left alone.
      const CameraOverlays = defineComponent({
        name: 'ArcGISCameraOverlays',
        setup() {
          return () => {
            void cameraTick.value;
            const typed = typedController.value;
            return [
              h(MapAttributionOverlay, {
                scope,
                camera: state.cameraPosition,
                designAttributionRules: state.mapDesignType.attributionRules,
              }),
              animationEntries.value.length > 0 && typed
                ? h(MarkerAnimationLayer, {
                    entries: animationEntries.value,
                    resolveScreenOffset: (entry) => typed.holder.toScreenOffset(entry.state.position),
                  })
                : null,
              bubbleEntries.value.length > 0 && typed
                ? h(
                    'div',
                    { style: { position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' } },
                    bubbleEntries.value.map((entry) => {
                      const screenOffset = typed.holder.toScreenOffset(entry.positionProvider());
                      if (!screenOffset) return null;
                      const icon = entry.icon;
                      return h(
                        InfoBubbleOverlay,
                        {
                          key: entry.id,
                          positionOffset: screenOffset,
                          iconSize: markerIconExtentPx(icon),
                          iconOffset: icon ? icon.anchor : { x: 0.5, y: 0.5 },
                          infoAnchorOffset: icon ? icon.infoAnchor : { x: 0.5, y: 0.5 },
                          tailOffset: entry.tailOffset,
                          bubbleStyle: { pointerEvents: 'auto' },
                        },
                        { default: () => [entry.content()] },
                      );
                    }),
                  )
                : null,
            ];
          };
        },
      });

      return () => {
        const tilt = tiltPlane.value;
        // holder の toScreenOffset が描画面（傾ける前の平面）の座標を外枠の座標へ写すのに使う。
        // 描画と同じ値をこの render で渡しておく（watch だと 1 フレーム遅れて InfoBubble がずれる）。
        // 内側の CameraOverlays はこの後に描かれる。
        const typed = typedController.value;
        if (typed) typed.holder.planeTiltDegrees = tilt;
        const error = initializationError.value;

        // 回した平面が元のフレームを覆うよう 200%（= 1 / cos(60°)）に広げてから回し、
        // 外側のコンテナでクリップする。遠近（CSS `perspective`）は掛けない — 正射影なら
        // 回した後の高さが `2 * cos(60°) = 1.0` でちょうど収まる。3D（SceneView）は
        // カメラが実際に傾くので変換しない。
        return h(
          'div',
          { style: { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' } },
          [
            h('div', {
              ref: container,
              class: useSceneView ? undefined : 'mapconductor-arcgis-2d-plane',
              style: tilt
                ? {
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: '200%',
                    height: '200%',
                    transform: `translate(-50%, -50%) rotateX(${tilt}deg)`,
                    transformOrigin: '50% 50%',
                    transformStyle: 'flat',
                    willChange: 'transform',
                    backfaceVisibility: 'hidden',
                  }
                : { position: 'absolute', inset: 0 },
            }),
            // 変換の外側に置く Esri ウィジェット（2D のみ）。`view.ui` の既定位置と同じく
            // ズームは左上、帰属表示は下端に置く。3D では `view.ui` の既定 UI をそのまま使う。
            ...(!useSceneView
              ? [
                  h('div', { ref: zoomNode, style: { position: 'absolute', top: '15px', left: '15px', zIndex: 2 } }),
                  h('div', { ref: attributionNode, style: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 2 } }),
                ]
              : []),
            missingApiKey || error
              ? h(
                  'div',
                  {
                    role: 'alert',
                    style: {
                      position: 'absolute',
                      inset: 0,
                      zIndex: 1000,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '24px',
                      boxSizing: 'border-box',
                      background: '#fff',
                      color: '#b91c1c',
                      fontFamily: 'sans-serif',
                      textAlign: 'center',
                    },
                  },
                  missingApiKey ? MISSING_API_KEY_MESSAGE : error?.message,
                )
              : null,
            h(CameraOverlays),
            slots.default?.(),
          ],
        );
      };
    },
  }) as unknown as SdkComponent<ArcGISMapViewProps, DefaultSlot>;
}

/**
 * ArcGIS map view on a 3D SceneView.
 *
 * Needs `state.apiKey` (`useArcGISViewState({ apiKey })`).
 */
export const ArcGISMapView = defineArcGISMapView('ArcGISMapView', true);

/** ArcGIS map view on a 2D MapView (tilt is emulated with a CSS transform). */
export const ArcGISMapView2D = defineArcGISMapView('ArcGISMapView2D', false);
