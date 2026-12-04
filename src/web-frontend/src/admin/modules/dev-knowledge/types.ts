export type Stage = 'scope' | 'decision' | 'verify' | 'reuse';
export type Kind = 'postmortem' | 'decision' | 'evidence' | 'standard' | 'plugin';
export type Priority = 'P0' | 'P1' | 'P2';

export interface Project {
  id: string;
  key: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface Attempt {
  id: string;
  sequence: number;
  approach: string;
  outcome: 'failed' | 'succeeded' | 'abandoned' | 'inconclusive';
  observation: string;
  evidence_uri: string;
  created_by: string;
  created_at: string;
}

export interface Evidence {
  id: string;
  title: string;
  kind: 'test' | 'log' | 'screenshot' | 'metric' | 'document' | 'reproduction';
  location: string;
  summary: string;
  result: 'passed' | 'failed' | 'inconclusive';
  created_by: string;
  created_at: string;
}

export interface Relation {
  id: string;
  target_item_id?: string | null;
  relation_type: 'implements' | 'caused_by' | 'verified_by' | 'uses_plugin' | 'supersedes' | 'relates_to';
  target_type: 'item' | 'code' | 'repo' | 'plugin' | 'doc' | 'test' | 'issue' | 'external';
  title: string;
  url: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Comment {
  id: string;
  content: string;
  created_by: string;
  created_at: string;
}

export interface Activity {
  id: string;
  event_type: string;
  from_stage?: Stage | null;
  to_stage?: Stage | null;
  detail: Record<string, unknown>;
  actor: string;
  created_at: string;
}

export interface DevItem {
  id: string;
  public_id: string;
  number: number;
  project_id: string;
  feature_key?: string | null;
  title: string;
  summary: string;
  kind: Kind;
  priority: Priority;
  stage: Stage;
  owner: string;
  due_date?: string | null;
  context: string;
  acceptance_criteria: string;
  failure_facts: string;
  root_cause: string;
  decision: string;
  consequences: string;
  verification_plan: string;
  prevention_rule: string;
  prevention_check: string;
  reuse_count: number;
  version: number;
  completion: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  tags: Tag[];
  attempts: Attempt[];
  evidence: Evidence[];
  relations: Relation[];
  comments: Comment[];
  activities: Activity[];
}

export interface FeatureAsset {
  key: string;
  title: string;
  asset_kind: string;
  target_type: string;
  path: string;
  url: string;
  symbol: string;
  required: boolean;
  linked: boolean;
}

export interface FeatureStatus {
  key: string;
  title: string;
  summary: string;
  project_key: string;
  project_name: string;
  project_id?: string | null;
  route: string;
  manifest_version: string;
  required_assets: string[];
  missing_assets: string[];
  assets_linked: boolean;
  assets: FeatureAsset[];
  item_id?: string | null;
  public_id?: string | null;
  stage?: Stage | null;
  completion: number;
  version: number;
}

export interface FeatureSyncResult {
  created: number;
  updated: number;
  unchanged: number;
  relations_added: number;
  features: FeatureStatus[];
}

export interface Stats {
  total: number;
  by_stage: Record<Stage, number>;
  evidence: number;
  passed_evidence: number;
}

export type ModelVerdict = 'unrated' | 'baseline' | 'improved' | 'mixed' | 'regressed' | 'failed';

export interface ModelRunSnapshot {
  data?: Record<string, unknown>;
  params?: Record<string, unknown>;
  quality?: Record<string, unknown>;
  refine_metrics?: Record<string, unknown>;
  holdout_eval?: Record<string, unknown>;
  task?: Record<string, unknown>;
  artifacts?: Record<string, unknown>;
}

export interface ModelRun {
  id: string;
  uid: string;
  family_key: string;
  version_label: string;
  capture_session_id?: string | null;
  import_uid?: string | null;
  lineage_status?: 'linked' | 'legacy';
  parent_run_uid?: string | null;
  capture?: Record<string, unknown>;
  config_hash?: string;
  artifact_sha256?: string;
  model_sha256?: string;
  gate_status?: string;
  gate?: Record<string, unknown>;
  promotion_stage?: string;
  is_baseline?: boolean;
  promoted_by?: string;
  promoted_at?: string | null;
  model_id?: string | null;
  engine: string;
  task_type: string;
  status: string;
  source_method: string;
  created_at?: string | null;
  finished_at?: string | null;
  duration_sec?: number | null;
  gaussians?: number | null;
  snapshot: ModelRunSnapshot;
  memory: string;
  defects: string;
  correction: string;
  next_step: string;
  verdict: ModelVerdict;
  evidence_uri: string;
  version: number;
  created_by: string;
  updated_by: string;
  recorded_at: string;
  updated_at: string;
}

export interface ModelFamily {
  family_key: string;
  count: number;
  latest_uid: string;
}

export interface ModelComparisonChange {
  group: string;
  group_label: string;
  key: string;
  label: string;
  before: unknown;
  after: unknown;
  delta: number | null;
}

export interface ModelComparison {
  left: ModelRun;
  right: ModelRun;
  changes: ModelComparisonChange[];
}

export interface ChangeGateEvent {
  ts: string;
  event: string;
  actor?: string;
  detail?: Record<string, unknown>;
  run_id?: string;
}

export interface ChangeGateManifest {
  id?: string;
  title?: string;
  tier?: string;
  status?: string;
  intent?: string;
  owner?: string;
  branch?: string;
  baseCommit?: string;
  headCommit?: string;
  startedAt?: string;
  closedAt?: string;
  notes?: string;
  scope?: { files?: string[]; outOfScope?: string[] };
  spec?: { goal?: string; nonGoals?: string[]; acceptance?: string } | null;
  plan?: { steps?: string[] } | null;
  baseline?: {
    kind?: string; command?: string; expected?: string; note?: string;
    capturedAt?: string; exit?: number | null; tail?: string;
  } | null;
  review?: { reviewer?: string; verdict?: string; note?: string; at?: string } | null;
}

export interface ChangeGateEvidence {
  headCommit?: string;
  createdAt?: string;
  commands?: { id: string; cmd: string; exit: number | null; ms?: number; tail?: string }[];
  checks?: { id: string; required: boolean; status: string; detail?: string }[];
  filesHash?: Record<string, string>;
  review?: { reviewer?: string; verdict?: string; note?: string } | null;
}

export interface ChangeGateItem {
  change_id: string;
  title: string;
  tier: string;
  status: string;
  intent?: string;
  owner?: string;
  branch?: string;
  base_commit?: string;
  head_commit?: string;
  started_at?: string;
  closed_at?: string;
  manifest_hash?: string;
  evidence_hash?: string;
  evidence_status: 'pass' | 'fail' | 'missing' | string;
  gates: string[];
  scope_files: string[];
  drift_files: string[];
  dev_item_id?: string | null;
  reviewer?: string;
  review_verdict?: string;
  audit_status?: 'ok' | 'warn' | 'fail' | string;
  last_synced_at?: string;
  last_audited_at?: string;
  source_missing: boolean;
  sync_state?: string;
  sync_error?: string;
  updated_at: string;
}

export interface ChangeGateDetail extends ChangeGateItem {
  manifest: ChangeGateManifest | null;
  evidence: ChangeGateEvidence | null;
  events: ChangeGateEvent[];
}

export interface ChangeGateCoverage {
  checked: number;
  with_gate: number;
  missing: number;
  percent: number;
  since: string;
  checked_at?: string | null;
  missing_commits: { commit: string; subject: string }[];
}

export interface ChangeGateSummary {
  total: number;
  by_status: Record<string, number>;
  by_tier: Record<string, number>;
  source_missing: number;
  sync_error: number;
  audit_fail: number;
  audit_warn: number;
  last_synced_at?: string | null;
  last_audited_at?: string | null;
  coverage?: ChangeGateCoverage;
}
