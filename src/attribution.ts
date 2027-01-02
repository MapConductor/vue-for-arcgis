import { watch } from '@arcgis/core/core/reactiveUtils';
import type MapView from '@arcgis/core/views/MapView';

const BLOCK = 'esri-attribution';
const CONTAINER_CLASSES = ['esri-widget', 'esri-view-attribution', BLOCK];

/**
 * view 自身の帰属表示を、view の中ではなく `container` に描く。
 *
 * @arcgis/core 5.x では帰属表示を view が自分で描き（`attributionVisible` /
 * `attributionItems`）、置き場所も `view.ui` の中ではなくその隣になった。Attribution
 * ウィジェットは非推奨。2D は view を CSS で傾けた平面に載せているので、そのままだと
 * 帰属表示も一緒に潰れ、200% に広げたぶん画面外へも出る。そこで 2D では view 側の表示を
 * 止め、同じ項目を変換の外側に同じマークアップで描く（Esri の CSS がそのまま当たる）。
 * 帰属表示は Esri の利用条件で必須なので必ず出す。
 */
export function mountAttribution(view: MapView, container: HTMLElement): () => void {
  view.attributionVisible = false;

  container.setAttribute('dir', 'ltr');
  container.classList.add(...CONTAINER_CLASSES);
  const sources = document.createElement('div');
  sources.className = `${BLOCK}__sources`;
  sources.tabIndex = 0;
  const poweredBy = document.createElement('div');
  poweredBy.className = `${BLOCK}__powered-by`;
  const link = document.createElement('a');
  link.className = `${BLOCK}__link`;
  link.href = 'https://www.esri.com/';
  link.rel = 'noreferrer';
  link.target = '_blank';
  link.textContent = 'Esri';
  poweredBy.append('Powered by ', link);
  container.append(sources, poweredBy);

  // 長いと省略記号で切れる。view の表示と同じく、クリックで全文を出す。
  const toggle = () => sources.classList.toggle(`${BLOCK}__sources--open`);
  sources.addEventListener('click', toggle);

  const handle = watch(
    () => view.attributionItems,
    (items) => {
      sources.textContent = (items ?? []).map((item) => item.text).join(' | ');
    },
    { initial: true },
  );

  return () => {
    handle.remove();
    sources.removeEventListener('click', toggle);
    container.replaceChildren();
    container.classList.remove(...CONTAINER_CLASSES);
    container.removeAttribute('dir');
    if (!view.destroyed) view.attributionVisible = true;
  };
}
