/**
 * Multi-dimensional repository analytics engine for the dashboard.
 *
 * Re-exports the single canonical deterministic analytics implementation from `@repo-doctor/core`
 * so the CLI, API server, and dashboard always produce identical numbers and formulas.
 */

export * from "../../../packages/core/src/analytics.js";
