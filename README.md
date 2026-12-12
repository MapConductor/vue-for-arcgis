# @mapconductor/vue-for-arcgis

ArcGIS provider for the MapConductor Vue SDK. The map logic is
`@mapconductor/js-for-arcgis`; this package adds `<ArcGISMapView>` (3D
SceneView), `<ArcGISMapView2D>` (2D MapView) and `useArcGISViewState()`.

```vue
<script setup lang="ts">
import { createGeoPoint, createMapCameraPosition } from '@mapconductor/js-sdk-core';
import { Marker } from '@mapconductor/js-sdk-vue';
import { ArcGISDesign, ArcGISMapView2D, useArcGISViewState } from '@mapconductor/vue-for-arcgis';

const tokyo = createGeoPoint({ latitude: 35.681, longitude: 139.767 });
const state = useArcGISViewState({
  apiKey: import.meta.env.VITE_ARCGIS_API_KEY,
  mapDesignType: ArcGISDesign.Streets,
  cameraPosition: createMapCameraPosition({ position: tokyo, zoom: 12 }),
});
</script>

<template>
  <ArcGISMapView2D :state="state" style="height: 400px">
    <Marker :position="tokyo" />
  </ArcGISMapView2D>
</template>
```

Esri's CSS is imported by the view itself. Same props as react-for-arcgis's
`ArcGISMapView`, except: `class` / `style` are attributes on the outer element,
callbacks can be written as `@map-click`, `@camera-move-end`, ..., the
children are the default slot, and React's `useSceneView` prop is the choice
of component (`ArcGISMapView` = 3D, `ArcGISMapView2D` = 2D). A full example is
in `../examples/basic` (`?provider=arcgis`, `?provider=arcgis-3d`).
