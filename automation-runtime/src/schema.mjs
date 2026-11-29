import { z } from 'zod';
import { isAbsolute, resolve } from 'node:path';

export const Id = z.string().regex(/^\d{1,32}$/);
export const SourceKey = z.string().regex(/^(pdd|1688):\d{1,32}$/);
export const Ref = z.string().min(1).refine(isAbsolute, 'Evidence reference must be an absolute path');
const Timestamp = z.string().refine(v => Number.isFinite(Date.parse(v)), 'Invalid timestamp');
const proof = { source_key: SourceKey, observed_at: Timestamp, evidence_ref: Ref };
export const REQUIRED_CHECKS = [
  'category_attributes','title_description','images_visual','main_image_count_and_order',
  'sku_enabled_and_image_binding','logistics','pricing','warehouse_stock','my_only'
];
export const TaskSchema = z.object({
  batch_id: z.string().min(1),
  scope: z.object({
    country: z.literal('MY'), store: z.literal('AutoRide.-MY'),
    multi_country: z.literal(false), max_products: z.literal(1)
  }).passthrough(),
  source: z.object({ platform:z.enum(['pdd','1688']), product_id:Id }).nullable(),
  collection_before_qualification: z.boolean().optional(),
  authorization: z.object({
    collect:z.boolean(), claim:z.boolean(), publish:z.boolean(),
    discount:z.boolean(), flash:z.boolean(), source_ref:Ref
  }).passthrough(),
  parent_task_ref: Ref.nullable(),
  pending_source_keys:z.array(SourceKey),
  pending_source_refs:z.array(Ref)
}).passthrough();
export const MaterialsSchema = z.object({
  ...proof, source_ref:Ref, manifest_ref:Ref,
  main_images:z.number().int().nonnegative(), detail_images:z.number().int().nonnegative(),
  videos:z.number().int().nonnegative(), download_failures:z.array(z.unknown()).length(0),
  gallery_coverage_verified:z.literal(true)
}).passthrough();
const qualifiedImages = z.object({
  clean_main_image_refs:z.array(Ref).min(5),
  distinct_content_verified:z.literal(true), matching_clean_verified:z.literal(true),
  visual_review_ref:Ref
}).passthrough();
export const NativeQualificationSchema = z.object({
  ...proof,
  sku:z.object({
    label:z.string().min(1), unit_count:z.number().int().positive(),
    complete:z.literal(true), cost_cny:z.number().positive().max(100),
    price_basis:z.string().min(1), conditions_verified:z.literal(true)
  }).passthrough(),
  logistics:z.object({
    weight_kg:z.number().positive(), estimated:z.boolean(), provenance_ref:Ref,
    estimate_authorization:z.object({source_key:SourceKey,instruction_ref:Ref,authorized_weight_kg:z.number().positive()}).nullable()
  }).passthrough(),
  images:qualifiedImages.optional()
}).passthrough().superRefine((v,c)=>{
  if(v.images && new Set(v.images.clean_main_image_refs).size!==v.images.clean_main_image_refs.length)
    c.addIssue({code:'custom',message:'Main image references must be distinct'});
  if(v.logistics.estimated && v.logistics.estimate_authorization?.source_key!==v.source_key)
    c.addIssue({code:'custom',message:'Estimated weight needs product-specific authorization'});
  if(v.logistics.estimated && v.logistics.estimate_authorization?.authorized_weight_kg!==v.logistics.weight_kg)
    c.addIssue({code:'custom',message:'Estimated weight differs from the product-specific authorized value'});
});
export const QualificationSchema = NativeQualificationSchema.safeExtend({ images:qualifiedImages });
export const ListingReviewSchema = z.object({
  ...proof,draft_id:Id,country:z.literal('MY'),store:z.literal('AutoRide.-MY'),
  multi_country:z.literal(false),currency:z.literal('MYR'),
  price_template:z.literal('跨境 马来西亚'),warehouse:z.literal('鑫标(手动管理)'),
  stock_per_sku:z.literal(1000),enabled_sku_count:z.number().int().positive(),
  sku_prices_myr:z.array(z.number().positive()).min(1),
  weight_saved_readback:z.literal(true),
  checks:z.object(Object.fromEntries(REQUIRED_CHECKS.map(k=>[k,z.enum(['verified','accepted_exception'])]))),
  accepted_exceptions:z.array(z.object({check:z.string(),source_key:SourceKey,authorization_ref:Ref})).default([])
}).passthrough().superRefine((v,c)=>{
  if(v.sku_prices_myr.length!==v.enabled_sku_count)c.addIssue({code:'custom',message:'Enabled SKU/price count mismatch'});
  for(const key of REQUIRED_CHECKS)if(v.checks[key]==='accepted_exception'&&!v.accepted_exceptions.some(e=>e.check===key&&e.source_key===v.source_key))
    c.addIssue({code:'custom',message:'Missing product-specific exception authorization: '+key});
});
export const ObservationSchema = z.object({
  ...proof,status:z.enum(['verified','pending','unknown','failed']),
  data:z.record(z.string(),z.unknown()).nullable()
}).passthrough();
const Sha256=z.string().regex(/^[a-f0-9]{64}$/);
export const IngestFailureReviewSchema=z.object({
  kind:z.literal('reviewed_ingest_failure_retry'),source_key:SourceKey,observed_at:Timestamp,
  failed_intent_id:z.string().min(1),failed_evidence_ref:Ref,failed_evidence_sha256:Sha256,
  parent_task_ref:Ref,parent_task_sha256:Sha256,parent_batch_id:z.string().min(1),collect:z.literal(true),
  scope:z.object({country:z.literal('MY'),store:z.literal('AutoRide.-MY'),multi_country:z.literal(false),max_products:z.literal(10),requested_count:z.literal(10),publication_limit:z.literal(10)}).strict(),
  continue_instruction_ref:Ref,continue_instruction_sha256:Sha256,
  quota_restored_ref:Ref,quota_restored_sha256:Sha256,quota_restored:z.literal(true),
  fresh_dedup_ref:Ref,fresh_dedup_sha256:Sha256,
  dedup:z.object({source_key:SourceKey,observed_at:Timestamp,request_and_render_verified:z.literal(true),collection_matches:z.literal(0),draft_matches:z.literal(0),online_matches:z.literal(0),pending_intents:z.literal(0)}).strict()
}).strict();
function campaign(off,value,unit) {
  return z.object({campaign_id:Id,online_product_ids:z.array(Id).length(1),discount_off_pct:z.literal(off),
    duration:z.object({value:z.literal(value),unit:z.literal(unit)}).strict(),auto_renew:z.literal(true),country:z.literal('MY'),store:z.literal('AutoRide.-MY'),
    submitted_ids:z.array(Id).length(1),success_ids:z.array(Id).length(1),pending_ids:z.array(Id).length(0),failures:z.array(z.unknown()).length(0),
    result_status:z.literal('verified'),row_evidence_ref:Ref
  }).strict().superRefine((v,c)=>{if(v.online_product_ids[0]!==v.submitted_ids[0]||v.submitted_ids[0]!==v.success_ids[0])c.addIssue({code:'custom',message:'Campaign terminal success must cover the exact submitted whitelist'});});
}
const approvedPublish=z.object({draft_id:Id,online_product_id:Id,audit_status:z.literal('APPROVED'),online_status:z.enum(['ACTIVATE','ACTIVE']),promotion_eligible:z.literal(true),promotion_candidate_ref:Ref.optional(),online_row_evidence_ref:Ref.optional()}).strict();
const onSaleWithUnexposedAudit=z.object({
  draft_id:Id,online_product_id:Id,audit_status:z.null(),audit_status_observation:z.literal('not_exposed'),
  online_status:z.literal('ACTIVE'),online_status_text:z.literal('在售中'),promotion_eligible:z.literal(true),
  promotion_candidate_ref:Ref,online_row_evidence_ref:Ref
}).strict().superRefine((v,c)=>{
  if(resolve(v.promotion_candidate_ref)===resolve(v.online_row_evidence_ref))c.addIssue({code:'custom',message:'On-sale row and promotion candidate require separate evidence files'});
});
export const PublishDataSchema=z.union([approvedPublish,onSaleWithUnexposedAudit]);
export const VerifiedDataSchemas = {
  ingest:z.object({collected:z.literal(true),record_id:Id.nullable(),source_platform:z.enum(['pdd','1688']),source_product_id:Id,collection_status:z.literal('success'),row_evidence_ref:Ref}).strict(),
  claim:z.object({draft_id:Id,country:z.literal('MY'),store:z.literal('AutoRide.-MY')}).strict(),
  save:z.object({draft_id:Id,saved_fields:z.array(z.string()).min(1),readback_verified:z.literal(true)}).strict(),
  publish:PublishDataSchema,
  discount:campaign(48,6,'calendar_month'),flash:campaign(49,3,'day')
};
export function parseTask(value) { return TaskSchema.parse(value); }
