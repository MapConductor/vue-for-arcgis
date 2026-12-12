import {
  ArcGISMapViewState,
  type ArcGISMapViewStateInterface,
  type ArcGISMapViewStateParams,
} from '@mapconductor/js-for-arcgis';

/**
 * Creates the view state for an `<ArcGISMapView>` / `<ArcGISMapView2D>`. The
 * Vue counterpart of react-for-arcgis's `useArcGISViewState`: call it once in
 * `setup()`. Pass the ArcGIS API key here (`{ apiKey }`).
 *
 * The state is a plain object on purpose. Keep it out of `ref()` /
 * `reactive()` (a deep proxy would wrap the map controller it holds); to
 * follow the camera, use `@camera-move-end` or read `state.cameraPosition`
 * in a handler.
 */
export function useArcGISViewState(params: ArcGISMapViewStateParams = {}): ArcGISMapViewStateInterface {
  return new ArcGISMapViewState(params);
}
