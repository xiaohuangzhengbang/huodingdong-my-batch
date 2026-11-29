import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadRun } from './engine.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function explicitMedia(content, copyPath, sourceKey) {
  const ref = resolve(dirname(copyPath), content.media_review_ref);
  const proof = read(ref);
  if (proof.source_key !== sourceKey || !Number.isFinite(Date.parse(proof.observed_at)) ||
      proof.matching_clean_verified !== true || proof.promotional_content_absent !== true ||
      !Array.isArray(proof.main_images) || proof.main_images.length < 5 || !Array.isArray(proof.sku_images)) {
    throw Error('Incomplete reviewed native media for ' + sourceKey);
  }
  const image = row => {
    const content_ref = resolve(dirname(ref), row.content_ref);
    if (typeof row.url !== 'string' || !/^https:\/\//.test(row.url) || digest(content_ref) !== row.content_sha256) {
      throw Error('Reviewed image URL or file changed for ' + sourceKey);
    }
    return { source_url: row.url, content_ref, content_sha256: row.content_sha256 };
  };
  const source_images = proof.main_images.map(image);
  const sku_images = proof.sku_images.map(row => ({ ...image(row), source_sku_id: row.source_sku_id }));
  if (new Set(source_images.map(row => row.source_url)).size !== source_images.length ||
      new Set(source_images.map(row => row.content_sha256)).size !== source_images.length ||
      sku_images.some(row => typeof row.source_sku_id !== 'string' || !row.source_sku_id.trim()) ||
      new Set(sku_images.map(row => row.source_sku_id)).size !== sku_images.length) {
    throw Error('Duplicate or incomplete image review for ' + sourceKey);
  }
  return { source_images, sku_images, source_visual_review_ref: ref,
    first_image_translation_required: false, translated_cover_review_ref: null };
}

export function buildContentPlans(taskPath, copyPath, { sourceKeys, native = false, onRejected } = {}) {
  const task = read(taskPath);
  const copy = read(copyPath);
  if (copy.batch_id !== task.batch_id) throw Error('Content copy batch mismatch');
  const build = product => {
    const { source_key, source_product_id, draft_id } = product.identity;
    const item = resolve(dirname(taskPath), 'items', source_product_id);
    const state = native ? loadRun(resolve(item, 'runtime-state.json')) : null;
    const qualifiedFile = resolve(item, 'runtime-qualification.json');
    const stored = !native || existsSync(qualifiedFile) ? read(qualifiedFile) : null;
    const qualification = state?.qualification ?? stored;
    const quotePath = resolve(item, 'quote.json');
    const quote = !native || existsSync(quotePath) ? read(quotePath) : null;
    const content = copy.products[source_product_id];
    if (qualification?.source_key !== source_key || quote && quote.cost_cny !== qualification.sku.cost_cny ||
        !qualification?.sku.conditions_verified || !content?.title?.trim() || !content.paragraphs?.length) {
      throw Error('Incomplete content inputs for ' + source_key);
    }
    if (native && content.media_review_ref) {
      const category = content.category_review_ref ? read(resolve(dirname(copyPath), content.category_review_ref)) : null;
      if (category && (category.source_key !== source_key || category.draft_id !== draft_id ||
          !Array.isArray(category.labels) || typeof category.expected !== 'string' || !category.expected ||
          !Array.isArray(category.fields) || category.fields.some(field =>
            field.required && field.title !== '属性' &&
            (!field.values.length || field.values.some(input => !String(input[1]).trim()))))) {
        throw Error('Verified category and required attribute readback missing for ' + source_key);
      }
      return { source_key, draft_id, title: content.title, paragraphs: content.paragraphs,
        source_sku: qualification.sku, source_skus: qualification.sku_matrix, logistics: qualification.logistics,
        ...(content.sku_option_labels !== undefined && { sku_option_labels: content.sku_option_labels }),
        ...(category && { category }),
        ...explicitMedia(content, copyPath, source_key), erp_image_binding_status: 'unverified', ready_to_publish: false };
    }
    const imageProof = qualification?.images ?? stored?.images;
    const materialPath = resolve(item, 'runtime-materials.json');
    const materials = !native || existsSync(materialPath) ? read(materialPath) : state?.materials;
    if (!qualification || !imageProof || !materials || materials.source_key !== source_key && native) {
      throw Error('Approved SKU and image evidence is incomplete for ' + source_key);
    }
    const review = read(imageProof.visual_review_ref);
    const manifest = read(materials.manifest_ref);
    if (review.source_key !== source_key) throw Error('Image review source changed for ' + source_key);
    const images = imageProof.clean_main_image_refs.map(file => {
      const content_sha256 = digest(file);
      const candidates = manifest.assets.filter(asset => asset.sha256 === content_sha256 &&
        resolve(dirname(materials.manifest_ref), asset.file) === resolve(file));
      return { content_ref: file, content_sha256, source_url: candidates.length === 1 ? candidates[0].url : null };
    });
    if (images.length < 5 || new Set(images.map(image => image.content_sha256)).size !== images.length) {
      throw Error('Distinct reviewed source images required for ' + source_key);
    }
    const requiresTranslation = /requires native translation|native translation required/i.test(review.basis ?? '');
    const cover = copy.translated_covers?.[source_product_id];
    if (cover) {
      const content_ref = resolve(dirname(copyPath), cover.content_ref);
      if (!requiresTranslation || cover.original_sha256 !== images[0].content_sha256 ||
          !/^https:\/\//.test(cover.url) || !cover.visual_review_ref) throw Error('Invalid translated cover binding for ' + source_key);
      readFileSync(resolve(dirname(copyPath), cover.visual_review_ref));
      const content_sha256 = digest(content_ref);
      if (content_sha256 !== cover.content_sha256 || images.slice(1).some(image => image.content_sha256 === content_sha256)) {
        throw Error('Translated cover content changed for ' + source_key);
      }
      images[0] = { content_ref, content_sha256, source_url: cover.url,
        original_source_sha256: cover.original_sha256 };
    }
    return { source_key, draft_id, ...content, source_sku: qualification.sku,
      logistics: qualification.logistics, source_images: images, source_visual_review_ref: imageProof.visual_review_ref,
      ...(native && { source_skus: qualification.sku_matrix }),
      translated_cover_review_ref: cover ? resolve(dirname(copyPath), cover.visual_review_ref) : null,
      first_image_translation_required: requiresTranslation && !cover,
      erp_image_binding_status: 'unverified', ready_to_publish: false };
  };
  return task.products.filter(product => !sourceKeys || sourceKeys.has(product.identity.source_key)).flatMap(product => {
    try {
      return [build(product)];
    } catch (error) {
      if (!onRejected) throw error;
      onRejected({ source_key: product.identity.source_key, status: 'needs_adjustment', reason: error.message });
      return [];
    }
  });
}
