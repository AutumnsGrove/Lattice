import { bindings, defineConfig, exports, triggers } from "cf/config";

// Local dev/e2e point the post-removal probe at Aspen's dev server instead of
// the public origin (#1762). Production leaves this unset.
const localSiteOrigin = process.env.GROVE_LOCAL_SITE_ORIGIN;

export default defineConfig({
	worker: {
		name: "grove-durable-objects",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		triggers: [
			triggers.scheduled({ schedule: "30 3 * * *" }),
			triggers.queue({
				name: "grove-feed-events",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
		],
		env: {
			SITE_ORIGIN: localSiteOrigin ? bindings.text(localSiteOrigin) : undefined,
			DB: bindings.d1({
				name: "grove-engine-db",
				id: "a6394da2-b7a6-48ce-b7fe-b1eb3e730e68",
			}),
			CURIO_DB: bindings.d1({
				name: "grove-curios-db",
				id: "b03756ad-30d7-427a-9a1b-ec2f6478fcbd",
			}),
			OBS_DB: bindings.d1({
				name: "grove-observability-db",
				id: "59e70f9e-8f9c-4021-96e5-1e130e753766",
			}),
			GROVEAUTH_DB: bindings.d1({
				name: "groveauth",
				id: "45eae4c7-8ae7-4078-9218-8e1677a4360f",
			}),
			KV: bindings.kv({
				id: "514e91e81cc44d128a82ec6f668303e4",
			}),
			IMAGES: bindings.r2({
				name: "grove-media",
			}),
			EXPORTS_BUCKET: bindings.r2({
				name: "grove-exports",
			}),
			FEED_QUEUE: bindings.queue({
				name: "grove-feed-events",
			}),
			ZEPHYR: bindings.worker({
				worker: "grove-zephyr",
			}),
			BILLING: bindings.worker({
				worker: "grove-billing-api",
			}),
			TENANTS: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "TenantDO",
			}),
			POST_META: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "PostMetaDO",
			}),
			POST_CONTENT: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "PostContentDO",
			}),
			SENTINEL: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "SentinelDO",
			}),
			THRESHOLD: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "ThresholdDO",
			}),
			FEED: bindings.durableObject({
				worker: "grove-durable-objects",
				exportName: "FeedDO",
			}),
		},
		// Every class here is live in the account. Keeping them all clarifies the
		// storage backend each namespace already uses (all SQLite).
		exports: {
			TenantDO: exports.durableObject({ storage: "sqlite" }),
			PostMetaDO: exports.durableObject({ storage: "sqlite" }),
			PostContentDO: exports.durableObject({ storage: "sqlite" }),
			SentinelDO: exports.durableObject({ storage: "sqlite" }),
			ThresholdDO: exports.durableObject({ storage: "sqlite" }),
			FeedDO: exports.durableObject({ storage: "sqlite" }),
			ExportDO: exports.durableObject({ storage: "sqlite" }),
			TriageDO: exports.durableObject({ storage: "sqlite" }),
			ChatDO: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
