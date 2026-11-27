// Product analytics on a private space: an event registry, a batching client, daily rollups and
// retention, and the views dashboards read. Nothing here knows about the app using it, so it can
// move to its own package later. Languid's own event types are in src/analytics-events.ts.

export { Analytics, type AnalyticsOptions, type Batch, pseudonym, pseudonymKey, type StoredEvent, type TrackResult } from './client.ts'
export { collections, type Collections, definitionErrors, errText, type EventClass, type EventType, propError, type PropType, type PropValue, Registry, rkeyOf, type SubjectKind, typeRecord } from './registry.ts'
export { type AnalyticsStore, type FirstSeen, type Rollup, rollupKey, RollupStep } from './rollup.ts'
export { dayRange, eventFunnel, funnel, type FunnelCohort, type Series, series, weekOf } from './views.ts'
