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
