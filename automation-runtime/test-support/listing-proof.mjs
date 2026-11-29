import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

// Offline fixtures model the same reviewed content and independently saved logistics as production.
export function boundListing(f, {weightKg = 0.3} = {}) {
 const prefix=f.listing.source_key.replace(':','-')+'-'+f.listing.draft_id+'-';
 const imageManifest=Array.from({length:5},(_,i)=>{const ref=f.file(prefix+'review-main-'+i+'.jpg',{offline_image_fixture:i});return {url:'https://images.example/'+i+'.jpg',content_ref:ref,content_sha256:createHash('sha256').update(readFileSync(ref)).digest('hex')};});
 const plan={source_key:f.listing.source_key,draft_id:f.listing.draft_id,country:'MY',store:'AutoRide.-MY',multi_country:false,content_revision:1,title:'One cleaning towel',paragraphs:['One towel'],images:imageManifest.map(x=>x.url),image_manifest:imageManifest,enabled_sku_labels:['Blue'],sku_mapping:[{source_sku_id:'sku-blue',label:'Blue',image_url:imageManifest[0].url}],logistics:{weight_kg:weightKg,dimensions_cm:[30,20,4],estimated:false}};
 const saved={source_key:plan.source_key,draft_id:plan.draft_id,weight_kg:weightKg,dimensions_cm:[30,20,4],saved_and_read_back:true,observed_at:'2026-11-10T00:00:02Z'};saved.evidence_ref=f.file(prefix+'saved-logistics.json',saved);
 const editReview={source_key:plan.source_key,draft_id:plan.draft_id,content_revision:1,observed_at:'2026-11-10T00:00:01Z',evidence_ref:f.proof,approved_plan:structuredClone(plan),checks:f.listing.checks,image_review:{items:structuredClone(imageManifest),distinct_content_verified:true,matching_clean_verified:true,promotional_content_absent:true,visual_review_ref:f.proof}};
 const category={category:'Car Cleaning Tools',material:'Microfiber'};
 const observed={...plan,observed_at:'2026-11-10T00:00:03Z',category_attributes:category,description_text:plan.paragraphs.join(''),description_images:plan.images,main_images:plan.images.map(url=>({url,complete:true,natural_width:800,natural_height:800})),sku_mapping:plan.sku_mapping.map(s=>({...s,price_myr:40,stock:1000})),logistics:{...saved,saved_readback_ref:saved.evidence_ref},currency:'MYR',price_template:f.listing.price_template,warehouse:f.listing.warehouse,errors:[],uploads_pending:false,truncated:false};
 const listing={...f.listing,content_revision:1,category_attributes:category,content_binding:{prepared:{plan,review:editReview},observed}};
 return {listing,plan,observed,saved};
}
