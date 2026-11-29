export const originalErpLanguage = `
  const keepOriginal = () => {
    document.documentElement?.setAttribute('translate', 'no');
    if (document.head && !document.head.querySelector('meta[name="google"][content="notranslate"]')) {
      const marker = document.createElement('meta');
      marker.name = 'google';
      marker.content = 'notranslate';
      document.head.append(marker);
    }
  };
  keepOriginal();
  document.addEventListener('DOMContentLoaded', keepOriginal, { once: true });
`;

export function listingReadbackControls(base, tiers, frameTitle, platform = 'pdd') {
  const field = (selector, property = 'value') => ({ selector, property });
  const switchField = selector => ({ selector, attribute: 'class',
    transform: { kind: 'boolean_class', checked_class: 't-is-checked' } });
  const storeField = part => ({ ...field('#productBase input[placeholder="请选择"]'), transform: { kind: 'store_path', part } });
  const config = base ? structuredClone(base) : {
    fields: {
      source_key: { ...field('#productBase input[placeholder="货源链接"]'), transform: { kind: 'source_key_from_url', platform } },
      country: storeField('country'), store: storeField('store'),
      multi_country: switchField('#productMultipleCountriesSales .product-multi-countries-switch .t-switch'),
      title: field('#productBase input[placeholder="产品标题"]'),
      weight_kg: field('#productLogistics input[placeholder="包裹重量"]'),
      length_cm: field('#productLogistics input[placeholder="长"]'),
      width_cm: field('#productLogistics input[placeholder="宽"]'),
      height_cm: field('#productLogistics input[placeholder="高"]'),
      currency: { ...field('', 'innerText'), transform: { kind: 'currency_label' } }
    },
    mainImagesSelector: '#productImage .g-image-self img',
    errorSelector: '.t-form__controls-message,.t-message--error,.t-notification--error',
    uploadingSelector: '.t-upload__card--loading,.t-upload__progress',
    sku: { tableSelector: '#productSale .sku-table table', rowSelector: 'tbody tr', enabled: switchField('.t-switch') }
  };
  const cell = n => 'td:nth-child(' + n + ')';
  config.descriptionSelector = '#productBase iframe[title="' + frameTitle + '"]';
  config.categoryAttributes = { category: { ...field('#productAttribute input[placeholder="请选择"]'), index: 0 } };
  config.sku.label = field(cell(2), 'innerText');
  config.sku.rowOptionLabels = Array.from({ length: tiers }, (_, n) => field(cell(n + 2), 'innerText'));
  config.sku.price_myr = field(cell(tiers + 2) + ' input');
  config.sku.source_price = field(cell(tiers + 3) + ' input');
  config.sku.stock = field(cell(tiers + 4) + ' input');
  config.fields.currency.selector = '#productSale .sku-table tbody tr:first-child ' + cell(tiers + 2) + ' .t-input-adornment__text';
  config.sku.optionGroups = Array.from({ length: tiers }, (_, n) => {
    const option = '[class*="t-form-item__tierList_' + n + '_optionList_"] input[placeholder="规格选项"]';
    if (n === 0) return { selector: '#productSale ' + option, property: 'value',
      imagesSelector: '.g-image-self img', imageCardsSelector: '#productSale .sku-image-pane .g-image-item',
      displayLabelsSelector: '#productSale .sku-image-pane .g-image-name' };
    return { selector: '#productSale ' + option, property: 'value',
      imagesSelector: '#productSale .product-sku-list:has(' + option + ') .sku-image-pane .g-image-self img',
      noImagePaneSelector: '.product-sku-list' };
  });
  return config;
}
