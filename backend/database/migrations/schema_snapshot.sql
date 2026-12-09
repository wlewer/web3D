-- =============================================================
-- web3D 完整表结构快照（给 dev-one 作者的建表/对表脚本）
-- 生成时间：2026-12-09 19:46 (GMT+8)
-- 真源：backend/web3d.db ｜ 表 85 张 ｜ 显式索引 173 个
-- 执行方式：python backend/database/migrations/apply_schema_additive.py --db <你的库>
--         （执行器自动：缺表建表 / 缺列 ADD COLUMN / 执行前备份 / integrity_check）
-- ⚠ 幂等加法：只建缺失的表、只补缺失的列；绝不删除/重命名既有字段（规范 §6.1）。
-- =============================================================

-- ===== 表（85 张，按名字母序）=====

-- 表：agent_lessons
CREATE TABLE IF NOT EXISTS agent_lessons (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT DEFAULT '',         -- 关联问题指纹（check|kind|subject），可空
  title       TEXT NOT NULL,
  problem     TEXT,                    -- 现象
  root_cause  TEXT NOT NULL,           -- 根因
  steps       TEXT,                    -- JSON 数组：处置步骤
  evidence    TEXT,                    -- JSON：工具/接口/日志/截图摘要
  verified    INTEGER DEFAULT 0,       -- 0 待验证 / 1 已验证（只有 1 才参与回答）
  verify_note TEXT,
  source      TEXT DEFAULT 'ai',       -- ai | manual
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  hits        INTEGER DEFAULT 0,
  last_used_at TEXT
);

-- 表：agent_proposals
CREATE TABLE IF NOT EXISTS agent_proposals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,         -- repeat_error|persistent_issue|diagnosis_unsaved|lesson_unverified|knowledge_gap|idea
  dedupe_key   TEXT NOT NULL UNIQUE,  -- kind|target（重复分析不重复建）
  title        TEXT NOT NULL,
  summary      TEXT,
  evidence     TEXT,                  -- JSON
  suggestion   TEXT,                  -- 建议动作
  verify_plan  TEXT,                  -- 怎么证明有效
  status       TEXT DEFAULT 'draft',  -- draft|accepted|rejected|done
  note         TEXT,
  created_by   TEXT,
  updated_by   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  occurrences  INTEGER DEFAULT 1
);

-- 表：agent_tool_calls
CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL,
  session_id   TEXT,
  user_id      TEXT,
  actor        TEXT,           -- user | ai | system | mcp
  plane        TEXT,           -- admin | user | mobile
  tool         TEXT NOT NULL,
  risk         TEXT,           -- read | write | destructive
  ok           INTEGER DEFAULT 0,
  error        TEXT,
  duration_ms  INTEGER DEFAULT 0,
  args_digest  TEXT,
  result_digest TEXT,
  fallback_from TEXT,
  created_at   TEXT DEFAULT (datetime('now'))
);

-- 表：ai_conversations
CREATE TABLE IF NOT EXISTS ai_conversations (
  id            TEXT PRIMARY KEY,     -- 会话ID（前端 chat id）
  title         TEXT NOT NULL,
  user_id       TEXT,
  team_id       TEXT DEFAULT 'default',
  dept          TEXT,
  agent_id      TEXT,                 -- 模型/智能体标识
  summary       TEXT,
  meta          TEXT,                 -- JSON（来源、上下文等）
  message_count INTEGER DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- 表：ai_messages
CREATE TABLE IF NOT EXISTS ai_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL,      -- user | assistant | tool
  content         TEXT,
  tools           TEXT,               -- JSON 数组（本轮工具名）
  source          TEXT,               -- model | kb | cache | error
  created_at      TEXT NOT NULL
);

-- 表：alembic_version
CREATE TABLE IF NOT EXISTS alembic_version (
	version_num VARCHAR(32) NOT NULL, 
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- 表：api_key_configs
CREATE TABLE IF NOT EXISTS api_key_configs (
	id VARCHAR(36) NOT NULL, 
	category VARCHAR(50) NOT NULL, 
	config_key VARCHAR(100) NOT NULL, 
	value TEXT, 
	label VARCHAR(200) NOT NULL, 
	description TEXT, 
	sort_order INTEGER NOT NULL, 
	is_active BOOLEAN NOT NULL, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_api_key_configs_category_key UNIQUE (category, config_key)
);

-- 表：audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
	id INTEGER NOT NULL, 
	user_id VARCHAR(36), 
	username VARCHAR(100), 
	action VARCHAR(50) NOT NULL, 
	target_type VARCHAR(50) NOT NULL, 
	target_id VARCHAR(36), 
	target_name VARCHAR(255), 
	status VARCHAR(50), 
	detail TEXT, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：change_gate_audit
CREATE TABLE IF NOT EXISTS change_gate_audit (
  id                 INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at         TEXT,
  run_id             TEXT,
  commits_checked    INTEGER DEFAULT 0,
  commits_with_gate  INTEGER DEFAULT 0,
  commits_missing    INTEGER DEFAULT 0,
  since              TEXT,
  details_json       TEXT
);

-- 表：change_gate_changes
CREATE TABLE IF NOT EXISTS change_gate_changes (
  change_id        TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  tier             TEXT NOT NULL,
  status           TEXT NOT NULL,
  intent           TEXT,
  owner            TEXT,
  branch           TEXT,
  base_commit      TEXT,
  head_commit      TEXT,
  started_at       TEXT,
  closed_at        TEXT,
  reviewer         TEXT,
  review_verdict   TEXT,
  audit_status     TEXT DEFAULT '',
  manifest_hash    TEXT,
  evidence_hash    TEXT,
  evidence_status  TEXT,
  gates_json       TEXT,
  scope_files      TEXT,
  drift_files      TEXT,
  dev_item_id      TEXT,
  last_sync_run_id TEXT,
  last_audit_run_id TEXT,
  last_synced_at   TEXT,
  last_audited_at  TEXT,
  source_missing   INTEGER DEFAULT 0,
  sync_state       TEXT DEFAULT 'ok',
  sync_error       TEXT,
  truncated        INTEGER DEFAULT 0,
  manifest_json    TEXT,
  evidence_json    TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

-- 表：change_gate_events
CREATE TABLE IF NOT EXISTS change_gate_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id   TEXT NOT NULL,
  ts          TEXT NOT NULL,
  event       TEXT NOT NULL,
  actor       TEXT,
  detail_json TEXT,
  event_key   TEXT UNIQUE,
  run_id      TEXT
);

-- 表：convert_tasks
CREATE TABLE IF NOT EXISTS convert_tasks (
	id VARCHAR(36) NOT NULL, 
	file_name VARCHAR(255) NOT NULL, 
	source_format VARCHAR(32) NOT NULL, 
	target_format VARCHAR(32) NOT NULL, 
	file_size VARCHAR(32), 
	status VARCHAR(16) NOT NULL, 
	progress INTEGER NOT NULL, 
	message TEXT, 
	output_path VARCHAR(512), 
	quality VARCHAR(16), 
	task_id VARCHAR(36) NOT NULL, 
	created_by VARCHAR(36), 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, model_id VARCHAR(36), 
	PRIMARY KEY (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- 表：dashboard_layouts
CREATE TABLE IF NOT EXISTS dashboard_layouts (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	created_by VARCHAR(36), 
	template_id VARCHAR(64) NOT NULL, 
	name VARCHAR(100), 
	blocks_json TEXT NOT NULL, 
	version INTEGER NOT NULL, 
	created_at DATETIME, 
	updated_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：dev_activities
CREATE TABLE IF NOT EXISTS dev_activities (
	id VARCHAR(36) NOT NULL, 
	item_id VARCHAR(36) NOT NULL, 
	event_type VARCHAR(40) NOT NULL, 
	from_stage VARCHAR(20), 
	to_stage VARCHAR(20), 
	detail JSON NOT NULL, 
	actor VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE
);

-- 表：dev_attempts
CREATE TABLE IF NOT EXISTS dev_attempts (
	id VARCHAR(36) NOT NULL, 
	item_id VARCHAR(36) NOT NULL, 
	sequence INTEGER NOT NULL, 
	approach TEXT NOT NULL, 
	outcome VARCHAR(20) NOT NULL, 
	observation TEXT NOT NULL, 
	evidence_uri VARCHAR(1000) NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE
);

-- 表：dev_comments
CREATE TABLE IF NOT EXISTS dev_comments (
	id VARCHAR(36) NOT NULL, 
	item_id VARCHAR(36) NOT NULL, 
	content TEXT NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE
);

-- 表：dev_evidence
CREATE TABLE IF NOT EXISTS dev_evidence (
	id VARCHAR(36) NOT NULL, 
	item_id VARCHAR(36) NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	kind VARCHAR(30) NOT NULL, 
	location VARCHAR(1000) NOT NULL, 
	summary TEXT NOT NULL, 
	result VARCHAR(20) NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE
);

-- 表：dev_item_tags
CREATE TABLE IF NOT EXISTS dev_item_tags (
	item_id VARCHAR(36) NOT NULL, 
	tag_id VARCHAR(36) NOT NULL, 
	PRIMARY KEY (item_id, tag_id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE, 
	FOREIGN KEY(tag_id) REFERENCES dev_tags (id) ON DELETE CASCADE
);

-- 表：dev_items
CREATE TABLE IF NOT EXISTS dev_items (
	id VARCHAR(36) NOT NULL, 
	number INTEGER NOT NULL, 
	project_id VARCHAR(36) NOT NULL, 
	feature_key VARCHAR(80), 
	title VARCHAR(200) NOT NULL, 
	summary TEXT NOT NULL, 
	kind VARCHAR(30) NOT NULL, 
	priority VARCHAR(5) NOT NULL, 
	stage VARCHAR(20) NOT NULL, 
	owner VARCHAR(100) NOT NULL, 
	due_date DATE, 
	context TEXT NOT NULL, 
	acceptance_criteria TEXT NOT NULL, 
	failure_facts TEXT NOT NULL, 
	root_cause TEXT NOT NULL, 
	decision TEXT NOT NULL, 
	consequences TEXT NOT NULL, 
	verification_plan TEXT NOT NULL, 
	prevention_rule TEXT NOT NULL, 
	prevention_check TEXT NOT NULL, 
	reuse_count INTEGER NOT NULL, 
	version INTEGER NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (number), 
	UNIQUE (id), 
	FOREIGN KEY(project_id) REFERENCES dev_projects (id) ON DELETE CASCADE
);

-- 表：dev_model_runs
CREATE TABLE IF NOT EXISTS dev_model_runs (
	id VARCHAR(36) NOT NULL, 
	uid VARCHAR(120) NOT NULL, 
	family_key VARCHAR(120) NOT NULL, 
	version_label VARCHAR(80) NOT NULL, 
	capture_session_id VARCHAR(36), 
	import_uid VARCHAR(40), 
	parent_run_uid VARCHAR(120), 
	engine VARCHAR(30) NOT NULL, 
	task_type VARCHAR(20) NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	source_method VARCHAR(30) NOT NULL, 
	created_at DATETIME, 
	finished_at DATETIME, 
	duration_sec INTEGER, 
	gaussians INTEGER, 
	config_hash VARCHAR(64) DEFAULT '' NOT NULL, 
	artifact_sha256 VARCHAR(64) DEFAULT '' NOT NULL, 
	model_sha256 VARCHAR(64) DEFAULT '' NOT NULL, 
	gate_status VARCHAR(20) DEFAULT 'not_evaluated' NOT NULL, 
	gate_json JSON DEFAULT '{}' NOT NULL, 
	promotion_stage VARCHAR(20) DEFAULT 'experimental' NOT NULL, 
	is_baseline BOOLEAN, 
	promoted_by VARCHAR(100) DEFAULT '' NOT NULL, 
	promoted_at DATETIME, 
	model_id VARCHAR(36), 
	snapshot_json JSON NOT NULL, 
	memory TEXT NOT NULL, 
	defects TEXT NOT NULL, 
	correction TEXT NOT NULL, 
	next_step TEXT NOT NULL, 
	verdict VARCHAR(20) NOT NULL, 
	evidence_uri VARCHAR(1000) NOT NULL, 
	version INTEGER NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	updated_by VARCHAR(100) NOT NULL, 
	recorded_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id)
);

-- 表：dev_projects
CREATE TABLE IF NOT EXISTS dev_projects (
	id VARCHAR(36) NOT NULL, 
	"key" VARCHAR(80) NOT NULL, 
	name VARCHAR(160) NOT NULL, 
	description TEXT NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	created_by VARCHAR(100) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id)
);

-- 表：dev_relations
CREATE TABLE IF NOT EXISTS dev_relations (
	id VARCHAR(36) NOT NULL, 
	item_id VARCHAR(36) NOT NULL, 
	target_item_id VARCHAR(36), 
	relation_type VARCHAR(30) NOT NULL, 
	target_type VARCHAR(30) NOT NULL, 
	title VARCHAR(200) NOT NULL, 
	url VARCHAR(1000) NOT NULL, 
	metadata JSON NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(item_id) REFERENCES dev_items (id) ON DELETE CASCADE, 
	FOREIGN KEY(target_item_id) REFERENCES dev_items (id) ON DELETE CASCADE
);

-- 表：dev_tags
CREATE TABLE IF NOT EXISTS dev_tags (
	id VARCHAR(36) NOT NULL, 
	project_id VARCHAR(36) NOT NULL, 
	name VARCHAR(60) NOT NULL, 
	color VARCHAR(20) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_dev_tags_project_name UNIQUE (project_id, name), 
	FOREIGN KEY(project_id) REFERENCES dev_projects (id) ON DELETE CASCADE
);

-- 表：effect_patterns
CREATE TABLE IF NOT EXISTS effect_patterns (
	"key" VARCHAR(64) NOT NULL, 
	label VARCHAR(120) NOT NULL, 
	hint VARCHAR(200), 
	kind VARCHAR(32), 
	knobs JSON, 
	enabled BOOLEAN NOT NULL, 
	sort INTEGER, 
	default_params JSON, 
	reported_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_by VARCHAR(36), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), base VARCHAR(64), lod BOOLEAN, 
	PRIMARY KEY ("key")
);

-- 表：effect_profiles
CREATE TABLE IF NOT EXISTS effect_profiles (
	id VARCHAR(36) NOT NULL, 
	profile_key VARCHAR(64) NOT NULL, 
	name VARCHAR(120) NOT NULL, 
	version INTEGER NOT NULL, 
	schema_version VARCHAR(32) NOT NULL, 
	payload JSON NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	checksum VARCHAR(64), 
	created_by VARCHAR(36), 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：frontend_errors
CREATE TABLE IF NOT EXISTS frontend_errors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,   -- 归并键：kind|message|route|stack首帧
  kind        TEXT NOT NULL,          -- error | unhandledrejection | resource | api
  message     TEXT,
  stack_top   TEXT,                   -- 栈首帧（截断）
  route       TEXT,                   -- 出问题的页面路由
  component   TEXT,                   -- 可选：ErrorBoundary/组件名
  user_id     TEXT,
  ua          TEXT,
  count       INTEGER DEFAULT 1,
  status      TEXT DEFAULT 'open',    -- open | resolved | silenced
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  last_bump   REAL DEFAULT 0
, source TEXT DEFAULT 'frontend');

-- 表：gallery_layout_settings
CREATE TABLE IF NOT EXISTS gallery_layout_settings (
	id VARCHAR(36) NOT NULL, 
	"key" VARCHAR(100) NOT NULL, 
	value JSON NOT NULL, 
	is_active BOOLEAN NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：health_diagnoses
CREATE TABLE IF NOT EXISTS health_diagnoses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL,          -- check|kind|subject（与台账/静默同口径）
  check_name  TEXT,
  kind        TEXT,
  subject     TEXT,
  title       TEXT,
  summary     TEXT NOT NULL,
  root_cause  TEXT,
  actions     TEXT,                   -- JSON 数组（建议步骤）
  confidence  TEXT,                   -- high | medium | low
  source      TEXT DEFAULT 'ai',      -- ai | manual
  model       TEXT,
  created_by  TEXT,
  created_at  TEXT NOT NULL
);

-- 表：health_issue_states
CREATE TABLE IF NOT EXISTS health_issue_states (
  fingerprint  TEXT PRIMARY KEY,
  check_name   TEXT,
  scope        TEXT,
  kind         TEXT,
  subject      TEXT,
  severity     TEXT,
  detail       TEXT,
  first_seen   TEXT,
  last_seen    TEXT,
  occurrences  INTEGER DEFAULT 1,
  status       TEXT DEFAULT 'new'      -- new | ongoing | resolved
);

-- 表：health_notify
CREATE TABLE IF NOT EXISTS health_notify (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  enabled         INTEGER DEFAULT 0,
  channels        TEXT DEFAULT '[]',
  flap_threshold  INTEGER DEFAULT 1,
  notify_recovery INTEGER DEFAULT 1,
  updated_at      TEXT
);

-- 表：health_runs
CREATE TABLE IF NOT EXISTS health_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts             TEXT NOT NULL,
  trigger_by     TEXT DEFAULT 'manual',   -- manual | auto | cli
  mode           TEXT DEFAULT 'dry-run',  -- dry-run | fix
  deep           INTEGER DEFAULT 0,
  status         TEXT DEFAULT 'green',    -- green | yellow | red
  total          INTEGER DEFAULT 0,
  high           INTEGER DEFAULT 0,
  medium         INTEGER DEFAULT 0,
  low            INTEGER DEFAULT 0,
  fixed          INTEGER DEFAULT 0,
  duration_ms    INTEGER DEFAULT 0,
  scopes         TEXT DEFAULT '[]',       -- 本次覆盖的 scope 列表 JSON
  issues_json    TEXT DEFAULT '[]',       -- 全量问题 JSON（供详情回看）
  created_at     TEXT DEFAULT (datetime('now'))
);

-- 表：health_settings
CREATE TABLE IF NOT EXISTS health_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  enabled         INTEGER DEFAULT 0,
  auto_fix        INTEGER DEFAULT 0,
  interval_min    INTEGER DEFAULT 30,
  deep            INTEGER DEFAULT 0,
  disabled_checks TEXT DEFAULT '[]',
  updated_at      TEXT
, scope TEXT DEFAULT '', fix_plugins TEXT DEFAULT '[]');

-- 表：health_silences
CREATE TABLE IF NOT EXISTS health_silences (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type  TEXT NOT NULL,          -- kind | scope | fingerprint
  target       TEXT NOT NULL,
  reason       TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT,
  ended_reason TEXT                    -- expired | revoked
);

-- 表：homepage_settings
CREATE TABLE IF NOT EXISTS homepage_settings (
	id VARCHAR(36) NOT NULL, 
	"key" VARCHAR(100) NOT NULL, 
	value JSON NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id)
);

-- 表：kb_misses
CREATE TABLE IF NOT EXISTS kb_misses (
  q_norm     TEXT PRIMARY KEY,
  q          TEXT NOT NULL,
  count      INTEGER DEFAULT 1,
  first_seen TEXT NOT NULL,
  last_seen  TEXT NOT NULL
);

-- 表：llm_model_configs
CREATE TABLE IF NOT EXISTS llm_model_configs (
	id VARCHAR(36) NOT NULL, 
	user_id VARCHAR(36) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	base_url VARCHAR(255) NOT NULL, 
	api_key_enc TEXT, 
	model_id VARCHAR(100) NOT NULL, 
	temperature FLOAT NOT NULL, 
	is_active BOOLEAN NOT NULL, 
	created_at DATETIME, 
	updated_at DATETIME, fallback_model_id VARCHAR(36), 
	PRIMARY KEY (id)
);

-- 表：metric_series
CREATE TABLE IF NOT EXISTS metric_series (
	id INTEGER NOT NULL, 
	tenant_id VARCHAR(36), 
	datasource_id VARCHAR(36), 
	entity_id VARCHAR(64), 
	metric VARCHAR(64) NOT NULL, 
	value FLOAT NOT NULL, 
	ts DATETIME NOT NULL, 
	created_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：model_annotations
CREATE TABLE IF NOT EXISTS model_annotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    annotation_id VARCHAR(64) NOT NULL,
    model_id VARCHAR(36) NOT NULL,
    tenant_id VARCHAR(36),
    parent_id VARCHAR(64),
    level INTEGER NOT NULL DEFAULT 0,
    kind VARCHAR(32) NOT NULL DEFAULT 'pin',
    min_dist FLOAT,
    max_dist FLOAT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    data JSON NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_by VARCHAR(36),
    deleted_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
, sync_uuid VARCHAR(36), sync_version INTEGER NOT NULL DEFAULT 0);

-- 表：model_assets
CREATE TABLE IF NOT EXISTS model_assets (
	id VARCHAR(36) NOT NULL, 
	model_id VARCHAR(36) NOT NULL, 
	asset_type VARCHAR(50) NOT NULL, 
	file_path VARCHAR(500) NOT NULL, 
	file_size INTEGER, 
	metadata_json TEXT, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	FOREIGN KEY(model_id) REFERENCES models_3d (id)
);

-- 表：model_categories
CREATE TABLE IF NOT EXISTS model_categories (
	id VARCHAR(36) NOT NULL, 
	code VARCHAR(20) NOT NULL, 
	label VARCHAR(50) NOT NULL, 
	sort_order INTEGER NOT NULL, 
	enabled BOOLEAN NOT NULL, 
	is_builtin BOOLEAN NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：model_likes
CREATE TABLE IF NOT EXISTS model_likes (
                    id VARCHAR(36) PRIMARY KEY,
                    model_id VARCHAR(36) NOT NULL REFERENCES models_3d(id) ON DELETE CASCADE,
                    visitor_id VARCHAR(64) NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );

-- 表：model_spatial_profiles
CREATE TABLE IF NOT EXISTS model_spatial_profiles (
	id INTEGER NOT NULL, 
	model_id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	real_height_meters FLOAT, 
	rotation JSON, 
	occluders JSON, 
	data JSON, 
	version INTEGER NOT NULL, 
	created_by VARCHAR(36), 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(model_id) REFERENCES models_3d (id) ON DELETE CASCADE
);

-- 表：models_3d
CREATE TABLE IF NOT EXISTS "models_3d" (
            id VARCHAR(36) PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            description TEXT,
            category VARCHAR(12) NOT NULL,
            status VARCHAR(8) NOT NULL,
            thumbnail_url VARCHAR,
            model_url VARCHAR NOT NULL,
            format VARCHAR(12) NOT NULL,
            file_size BIGINT NOT NULL,
            polygon_count INTEGER,
            texture_count INTEGER,
            metadata_json JSON,
            tags JSON,
            created_by VARCHAR(36) NOT NULL,
            reviewed_by VARCHAR(36),
            reviewed_at DATETIME,
            rejection_reason TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            display_name VARCHAR(255),
            icon VARCHAR(50),
            color_hex VARCHAR(7),
            show_on_homepage BOOLEAN DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            model_url_fallback TEXT,
            show_in_gallery BOOLEAN DEFAULT 0,
            tenant_id VARCHAR(36),
            likes_count INTEGER DEFAULT 0,
            views_count INTEGER DEFAULT 0,
            stream_url TEXT,
            camera_params TEXT,
            data_source TEXT DEFAULT 'official'
        , homepage_added BOOLEAN DEFAULT 0, show_in_mobile BOOLEAN, mobile_visible BOOLEAN DEFAULT 1);

-- 表：nav_menu_settings
CREATE TABLE IF NOT EXISTS nav_menu_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL DEFAULT '{}',
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

-- 表：nav_menu_versions
CREATE TABLE IF NOT EXISTS nav_menu_versions (
                    id TEXT PRIMARY KEY,
                    version_number INTEGER NOT NULL,
                    snapshot TEXT NOT NULL,
                    description TEXT,
                    created_by TEXT,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    is_active INTEGER NOT NULL DEFAULT 0
                );

-- 表：nav_menus
CREATE TABLE IF NOT EXISTS nav_menus (
	id VARCHAR(36) NOT NULL, 
	parent_id VARCHAR(36), 
	label JSON NOT NULL, 
	icon VARCHAR(50), 
	route VARCHAR(100) NOT NULL, 
	page_title VARCHAR(200), 
	template_id VARCHAR(36), 
	page_component VARCHAR(100), 
	sort_order INTEGER, 
	is_visible BOOLEAN, 
	auth_required BOOLEAN, 
	config JSON, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, tenant_id VARCHAR(36) REFERENCES tenants(id), is_published BOOLEAN NOT NULL DEFAULT 1, scope TEXT NOT NULL DEFAULT 'website', menu_type INTEGER NOT NULL DEFAULT 1, component_key TEXT, perms TEXT, redirect TEXT, terminal TEXT NOT NULL DEFAULT 'web', is_hidden BOOLEAN NOT NULL DEFAULT 0, always_show BOOLEAN NOT NULL DEFAULT 0, keep_alive BOOLEAN NOT NULL DEFAULT 0, show_badge BOOLEAN NOT NULL DEFAULT 0, route_params TEXT, debug_scope TEXT, debug_enabled BOOLEAN NOT NULL DEFAULT 0, 
	PRIMARY KEY (id), 
	FOREIGN KEY(parent_id) REFERENCES nav_menus (id), 
	UNIQUE (route), 
	FOREIGN KEY(template_id) REFERENCES website_templates (id) ON DELETE SET NULL
);

-- 表：official_repos
CREATE TABLE IF NOT EXISTS official_repos (
	id VARCHAR(36) NOT NULL, 
	repo_key VARCHAR(64) NOT NULL, 
	display_name VARCHAR(64) NOT NULL, 
	upstream VARCHAR(128), 
	repo_type VARCHAR(32), 
	local_path VARCHAR(255), 
	version VARCHAR(64), 
	"commit" VARCHAR(64), 
	branch VARCHAR(32), 
	synced_at DATETIME, 
	status VARCHAR(16), 
	note TEXT, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：opensplat_tasks
CREATE TABLE IF NOT EXISTS opensplat_tasks (
    uid VARCHAR(64) PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'processing',
    progress INTEGER DEFAULT 0,
    step_info VARCHAR(64),
    phase VARCHAR(64),
    total_iters INTEGER,
    checkpoint_step INTEGER,
    message TEXT,
    task_type VARCHAR(16) DEFAULT 'train',
    engine VARCHAR(32) DEFAULT 'opensplat',
    device VARCHAR(32) DEFAULT 'cpu',
    result_url VARCHAR(512),
    error_detail TEXT,
    ai_json TEXT,
    started_at DATETIME,
    finished_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
, capture_session_id VARCHAR(36), import_uid VARCHAR(40), input_kind VARCHAR(24));

-- 表：ops_jobs
CREATE TABLE IF NOT EXISTS ops_jobs (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,          -- pack_backend / pack_offline / pg_migrate …
  title       TEXT,
  status      TEXT DEFAULT 'queued',  -- queued|running|success|failed|canceled
  progress    INTEGER DEFAULT 0,      -- 0..100（拿不到确切进度时为 0）
  message     TEXT,
  log_path    TEXT,
  payload     TEXT,                   -- JSON：请求参数
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  started_at  TEXT,
  finished_at TEXT
, artifacts TEXT);

-- 表：ops_task_runs
CREATE TABLE IF NOT EXISTS ops_task_runs (
  id          TEXT PRIMARY KEY,
  task_id     TEXT,
  code        TEXT,
  name        TEXT,
  mode        TEXT,                   -- cron|manual
  status      TEXT,                   -- running|success|failed|skipped
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  result      TEXT,                   -- JSON
  error       TEXT
, log_path TEXT);

-- 表：ops_tasks
CREATE TABLE IF NOT EXISTS ops_tasks (
  id          TEXT PRIMARY KEY,
  code        TEXT UNIQUE NOT NULL,   -- 稳定编码（执行记录按它归档）
  name        TEXT NOT NULL,
  cron        TEXT,                   -- 5 段 cron（分 时 日 月 周），空=仅手动
  handler     TEXT,                   -- 内置处理器 code 或自定义代码（仅存档）
  params      TEXT DEFAULT '{}',
  enabled     INTEGER DEFAULT 1,
  skip_if_running INTEGER DEFAULT 1,
  max_instances    INTEGER DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  last_error  TEXT,
  next_run_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 表：orbit_capture_profiles
CREATE TABLE IF NOT EXISTS orbit_capture_profiles (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	created_by VARCHAR(36) NOT NULL, 
	model_key VARCHAR(512) NOT NULL, 
	model_name VARCHAR(255), 
	kind VARCHAR(16), 
	hint VARCHAR(255), 
	url TEXT, 
	snapshot JSON NOT NULL, 
	snapshot_v INTEGER NOT NULL, 
	summary JSON, 
	runs JSON, 
	frames INTEGER NOT NULL, 
	pass_rate FLOAT NOT NULL, 
	poster_data TEXT, 
	gallery_data JSON, 
	starred BOOLEAN NOT NULL, 
	starred_at DATETIME, 
	version INTEGER NOT NULL, 
	deleted_at DATETIME, 
	created_at DATETIME, 
	updated_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：orbit_capture_sessions
CREATE TABLE IF NOT EXISTS orbit_capture_sessions (
	id VARCHAR(36) NOT NULL, 
	capture_token VARCHAR(80), 
	import_uid VARCHAR(40) NOT NULL, 
	profile_id VARCHAR(36), 
	created_by VARCHAR(36) NOT NULL, 
	family_key VARCHAR(120) NOT NULL, 
	model_key VARCHAR(512) NOT NULL, 
	work_ref VARCHAR(160) NOT NULL, 
	scene_ref VARCHAR(160) NOT NULL, 
	status VARCHAR(24) NOT NULL, 
	grade VARCHAR(8) NOT NULL, 
	grade_reason JSON NOT NULL, 
	frame_count INTEGER NOT NULL, 
	manifest_json JSON NOT NULL, 
	artifact_uri TEXT NOT NULL, 
	artifact_sha256 VARCHAR(64) NOT NULL, 
	manifest_sha256 VARCHAR(64) NOT NULL, 
	created_at DATETIME, 
	finished_at DATETIME, 
	updated_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：orbit_capture_user_state
CREATE TABLE IF NOT EXISTS orbit_capture_user_state (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	created_by VARCHAR(36) NOT NULL, 
	session JSON, 
	locks JSON, 
	client_saved_at BIGINT, 
	version INTEGER NOT NULL, 
	created_at DATETIME, 
	updated_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：outputs_cleanup_settings
CREATE TABLE IF NOT EXISTS outputs_cleanup_settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  enabled        INTEGER DEFAULT 1,
  retention_days INTEGER DEFAULT 7,
  warn_gb        REAL    DEFAULT 10,
  critical_gb    REAL    DEFAULT 30,
  last_run_at    TEXT,
  last_result    TEXT
);

-- 表：page_sessions
CREATE TABLE IF NOT EXISTS page_sessions (
  session_id TEXT PRIMARY KEY,
  route      TEXT,
  user_id    TEXT,
  ua         TEXT,
  started_at TEXT NOT NULL,
  last_seen  TEXT NOT NULL,
  clean_exit INTEGER DEFAULT 0
, is_probe INTEGER DEFAULT 0, heap_mb REAL, visibility TEXT, gl_ctx INTEGER DEFAULT 0, probe_reason TEXT);

-- 表：page_versions
CREATE TABLE IF NOT EXISTS page_versions (
	id VARCHAR(36) NOT NULL, 
	page_id VARCHAR(36) NOT NULL, 
	version_number INTEGER NOT NULL, 
	schema_json TEXT NOT NULL, 
	change_summary VARCHAR(500), 
	created_by VARCHAR(36), 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(page_id) REFERENCES pages (id) ON DELETE CASCADE, 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- 表：pages
CREATE TABLE IF NOT EXISTS pages (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	title VARCHAR(200) NOT NULL, 
	slug VARCHAR(200) NOT NULL, 
	description TEXT, 
	status VARCHAR(20), 
	current_version INTEGER, 
	schema_json TEXT, 
	published_schema_json TEXT, 
	seo_title VARCHAR(200), 
	seo_description TEXT, 
	is_homepage BOOLEAN, 
	created_by VARCHAR(36), 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(tenant_id) REFERENCES tenants (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- 表：panel_templates
CREATE TABLE IF NOT EXISTS panel_templates (
	id INTEGER NOT NULL, 
	template_id VARCHAR(64) NOT NULL, 
	tenant_id VARCHAR(36), 
	name VARCHAR(64) NOT NULL, 
	kind VARCHAR(8) NOT NULL, 
	skin VARCHAR(16) NOT NULL, 
	blocks JSON NOT NULL, 
	data JSON, 
	is_public BOOLEAN NOT NULL, 
	is_builtin BOOLEAN NOT NULL, 
	sort_order INTEGER NOT NULL, 
	version INTEGER NOT NULL, 
	created_by VARCHAR(36), 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：registered_components
CREATE TABLE IF NOT EXISTS registered_components (
	id VARCHAR(36) NOT NULL, 
	component_type VARCHAR(100) NOT NULL, 
	display_name VARCHAR(200) NOT NULL, 
	description TEXT, 
	icon VARCHAR(50), 
	category VARCHAR(50) NOT NULL, 
	prop_schema JSON NOT NULL, 
	is_builtin BOOLEAN, 
	is_active BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, tenant_id VARCHAR(36) REFERENCES tenants(id), tech_doc TEXT, 
	PRIMARY KEY (id)
);

-- 表：render_config_snapshots
CREATE TABLE IF NOT EXISTS render_config_snapshots (
	id VARCHAR(36) NOT NULL, 
	snapshot JSON NOT NULL, 
	reason VARCHAR(255), 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：render_engines
CREATE TABLE IF NOT EXISTS render_engines (
	id VARCHAR(36) NOT NULL, 
	engine_key VARCHAR(32) NOT NULL, 
	version VARCHAR(32) NOT NULL, 
	engine_kind VARCHAR(16) NOT NULL, 
	viewer_path VARCHAR(255), 
	entry_params JSON, 
	supported_formats JSON, 
	gpu_tier VARCHAR(16), 
	max_file_size BIGINT, 
	is_active BOOLEAN, 
	status VARCHAR(16), 
	priority INTEGER, 
	checksum VARCHAR(64), 
	archived_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), display_name VARCHAR(64), is_bindable BOOLEAN NOT NULL DEFAULT 1, alias VARCHAR(64), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_render_engines_key_version UNIQUE (engine_key, version)
);

-- 表：render_strategy
CREATE TABLE IF NOT EXISTS render_strategy (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(64) NOT NULL, 
	engine_chain JSON NOT NULL, 
	rollout INTEGER, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id)
);

-- 表：runtime_meta
CREATE TABLE IF NOT EXISTS runtime_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT
);

-- 表：scene_annotations
CREATE TABLE IF NOT EXISTS scene_annotations (
	id INTEGER NOT NULL, 
	annotation_id VARCHAR(64) NOT NULL, 
	scene_id VARCHAR(36) NOT NULL, 
	instance_id VARCHAR(64), 
	model_id VARCHAR(36), 
	kind VARCHAR(16) NOT NULL, 
	seq INTEGER NOT NULL, 
	title VARCHAR(128), 
	anchor_x FLOAT NOT NULL, 
	anchor_y FLOAT NOT NULL, 
	anchor_z FLOAT NOT NULL, 
	offset_along FLOAT, 
	data JSON, 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(scene_id) REFERENCES scenes (id) ON DELETE CASCADE
);

-- 表：scene_instances
CREATE TABLE IF NOT EXISTS scene_instances (
	id INTEGER NOT NULL, 
	instance_id VARCHAR(64) NOT NULL, 
	scene_id VARCHAR(36) NOT NULL, 
	model_id VARCHAR(36), 
	alias VARCHAR(128), 
	category VARCHAR(64), 
	sort_order INTEGER NOT NULL, 
	pos_x FLOAT, 
	pos_y FLOAT, 
	pos_z FLOAT, 
	rotation_y FLOAT, 
	scale FLOAT, 
	real_height_mm FLOAT, 
	model_height_m FLOAT, 
	data JSON NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(scene_id) REFERENCES scenes (id) ON DELETE CASCADE
);

-- 表：scene_templates
CREATE TABLE IF NOT EXISTS scene_templates (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(255) NOT NULL, 
	description TEXT, 
	category VARCHAR(12) NOT NULL, 
	status VARCHAR(9) NOT NULL, 
	thumbnail_url VARCHAR, 
	spark_config JSON NOT NULL, 
	tags JSON, 
	usage_count INTEGER NOT NULL, 
	like_count INTEGER NOT NULL, 
	version VARCHAR(20) NOT NULL, 
	is_featured BOOLEAN NOT NULL, 
	created_by VARCHAR(36) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME, tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- 表：scenes
CREATE TABLE IF NOT EXISTS scenes (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(128) NOT NULL, 
	slug VARCHAR(128), 
	status VARCHAR(16) NOT NULL, 
	tenant_id VARCHAR(36), 
	created_by VARCHAR(36), 
	room_model_id VARCHAR(36), 
	room JSON, 
	cruise JSON, 
	cover_url VARCHAR(512), 
	published_manifest JSON, 
	published_at DATETIME, 
	version INTEGER NOT NULL, 
	data JSON, 
	deleted_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), panels JSON, publish_token VARCHAR(64), 
	PRIMARY KEY (id)
);

-- 表：schema_dict
CREATE TABLE IF NOT EXISTS schema_dict (
            table_name   VARCHAR(128) PRIMARY KEY,
            table_comment TEXT NOT NULL DEFAULT '',
            created_at   VARCHAR(32) NOT NULL DEFAULT ''
        );

-- 表：stage_jobs
CREATE TABLE IF NOT EXISTS stage_jobs (
	id VARCHAR(36) NOT NULL, 
	user_id VARCHAR(36) NOT NULL, 
	kind VARCHAR(24) NOT NULL, 
	status VARCHAR(16) NOT NULL, 
	progress INTEGER NOT NULL, 
	stage VARCHAR(32), 
	input_url VARCHAR(1024), 
	output_url VARCHAR(1024), 
	error_code VARCHAR(64), 
	message TEXT, 
	params_json TEXT, 
	result_json TEXT, 
	started_at DATETIME, 
	finished_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);

-- 表：supersplat_tasks
CREATE TABLE IF NOT EXISTS supersplat_tasks (
	id VARCHAR(36) NOT NULL, 
	model_id VARCHAR(64) NOT NULL, 
	version INTEGER, 
	title VARCHAR(256), 
	status VARCHAR(20) NOT NULL, 
	progress INTEGER, 
	message VARCHAR(512), 
	gaussian_count INTEGER, 
	compressed_size FLOAT, 
	ply_size FLOAT, 
	meta_json JSON, 
	file_list JSON, 
	output_dir VARCHAR(512), 
	ply_path VARCHAR(512), 
	error_detail TEXT, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), cdn_used VARCHAR(256), downloaded_files INTEGER, remark VARCHAR(512), imported INTEGER DEFAULT 0, imported_model_id VARCHAR(36), platform VARCHAR(20) DEFAULT 'supersplat' NOT NULL, 
	PRIMARY KEY (id)
);

-- 表：tech_radar
CREATE TABLE IF NOT EXISTS tech_radar (
  repo_full_name TEXT PRIMARY KEY,
  owner          TEXT,
  owner_avatar   TEXT,
  description    TEXT,
  stars          INTEGER DEFAULT 0,
  forks          INTEGER DEFAULT 0,
  language       TEXT,
  topics         TEXT,            -- JSON 数组
  html_url       TEXT,
  homepage       TEXT,
  license        TEXT,
  pushed_at      TEXT,
  latest_release TEXT,
  release_url    TEXT,
  is_dependency  INTEGER DEFAULT 0,
  local_version  TEXT,
  fetched_at     TEXT
, is_fork INTEGER DEFAULT 0);

-- 表：tech_radar_history
CREATE TABLE IF NOT EXISTS tech_radar_history (
  repo_full_name TEXT NOT NULL,
  fetched_at     TEXT NOT NULL,
  stars          INTEGER DEFAULT 0,
  forks          INTEGER DEFAULT 0,
  language       TEXT,
  pushed_at      TEXT,
  latest_release TEXT,
  local_version  TEXT,
  PRIMARY KEY (repo_full_name, fetched_at)
);

-- 表：tech_radar_meta
CREATE TABLE IF NOT EXISTS tech_radar_meta (
  k TEXT PRIMARY KEY,
  v TEXT
);

-- 表：tech_radar_tags
CREATE TABLE IF NOT EXISTS tech_radar_tags (
  repo_full_name TEXT NOT NULL,
  category       TEXT NOT NULL,
  PRIMARY KEY (repo_full_name, category)
);

-- 表：template_slots
CREATE TABLE IF NOT EXISTS template_slots (
	id VARCHAR(36) NOT NULL, 
	template_id VARCHAR(36) NOT NULL, 
	slot_key VARCHAR(100) NOT NULL, 
	component_type VARCHAR(100) NOT NULL, 
	sort_order INTEGER, 
	component_config JSON NOT NULL, 
	is_dynamic BOOLEAN, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	FOREIGN KEY(template_id) REFERENCES website_templates (id) ON DELETE CASCADE
);

-- 表：template_versions
CREATE TABLE IF NOT EXISTS template_versions (
	id VARCHAR(36) NOT NULL, 
	template_id VARCHAR(36) NOT NULL, 
	version VARCHAR(20) NOT NULL, 
	spark_config JSON NOT NULL, 
	change_log TEXT, 
	created_by VARCHAR(36) NOT NULL, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	FOREIGN KEY(template_id) REFERENCES scene_templates (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- 表：tenant_configs
CREATE TABLE IF NOT EXISTS tenant_configs (
                id VARCHAR(36) PRIMARY KEY,
                tenant_id VARCHAR(36) NOT NULL UNIQUE,
                theme_config TEXT,
                site_title VARCHAR(255),
                site_description TEXT,
                meta_keywords VARCHAR(500),
                features_enabled TEXT,
                custom_head_html TEXT,
                custom_footer_html TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
            );

-- 表：tenant_engine_policy
CREATE TABLE IF NOT EXISTS tenant_engine_policy (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36) NOT NULL, 
	engine_key VARCHAR(32) NOT NULL, 
	is_enabled BOOLEAN, 
	is_default BOOLEAN, 
	priority INTEGER, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_tenant_engine_policy UNIQUE (tenant_id, engine_key), 
	FOREIGN KEY(tenant_id) REFERENCES tenants (id)
);

-- 表：tenants
CREATE TABLE IF NOT EXISTS tenants (
                id VARCHAR(36) PRIMARY KEY,
                name VARCHAR(255) NOT NULL,
                slug VARCHAR(100) NOT NULL UNIQUE,
                domain VARCHAR(255),
                api_key VARCHAR(255) UNIQUE,
                plan_type VARCHAR(50) NOT NULL DEFAULT 'free',
                status VARCHAR(20) NOT NULL DEFAULT 'active',
                max_models INTEGER DEFAULT 10,
                max_storage_bytes BIGINT DEFAULT 1073741824,
                max_ai_generations_monthly INTEGER DEFAULT 50,
                max_pages INTEGER DEFAULT 5,
                owner_user_id VARCHAR(36),
                logo_url VARCHAR(500),
                favicon_url VARCHAR(500),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP,
                FOREIGN KEY (owner_user_id) REFERENCES users(id)
            );

-- 表：twin_datasources
CREATE TABLE IF NOT EXISTS twin_datasources (
	id VARCHAR(36) NOT NULL, 
	tenant_id VARCHAR(36), 
	created_by VARCHAR(36), 
	name VARCHAR(100) NOT NULL, 
	type VARCHAR(16) NOT NULL, 
	config_enc TEXT, 
	refresh_interval INTEGER, 
	is_active BOOLEAN NOT NULL, 
	created_at DATETIME, 
	updated_at DATETIME, 
	PRIMARY KEY (id)
);

-- 表：user_quotas
CREATE TABLE IF NOT EXISTS user_quotas (
	id VARCHAR(36) NOT NULL, 
	user_id VARCHAR(36) NOT NULL, 
	total_quota BIGINT NOT NULL, 
	used_quota BIGINT NOT NULL, 
	remaining_quota BIGINT NOT NULL, 
	package_type VARCHAR(50) NOT NULL, 
	package_name VARCHAR(100), 
	starts_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	expires_at DATETIME, 
	total_generations INTEGER NOT NULL, 
	successful_generations INTEGER NOT NULL, 
	failed_generations INTEGER NOT NULL, 
	last_used_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 表：user_settings
CREATE TABLE IF NOT EXISTS user_settings (
	id VARCHAR(36) NOT NULL, 
	user_id VARCHAR(36) NOT NULL, 
	"key" VARCHAR(100) NOT NULL, 
	value JSON NOT NULL, 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36) REFERENCES tenants(id), 
	PRIMARY KEY (id), 
	CONSTRAINT uq_user_settings_key UNIQUE (user_id, "key"), 
	FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 表：users
CREATE TABLE IF NOT EXISTS users (
	id VARCHAR(36) NOT NULL, 
	username VARCHAR(50) NOT NULL, 
	email VARCHAR(255) NOT NULL, 
	password_hash VARCHAR(255) NOT NULL, 
	phone VARCHAR(20), 
	avatar_url VARCHAR, 
	role VARCHAR(6) NOT NULL, 
	status VARCHAR(8) NOT NULL, 
	storage_quota BIGINT, 
	storage_used BIGINT, 
	last_login_at DATETIME, 
	created_at DATETIME DEFAULT (CURRENT_TIMESTAMP), 
	updated_at DATETIME DEFAULT (CURRENT_TIMESTAMP), tenant_id VARCHAR(36), wechat_openid VARCHAR(128) NULL, wechat_unionid VARCHAR(128) NULL, 
	PRIMARY KEY (id)
);

-- 表：website_templates
CREATE TABLE IF NOT EXISTS website_templates (
	id VARCHAR(36) NOT NULL, 
	name VARCHAR(200) NOT NULL, 
	description TEXT, 
	thumbnail_url VARCHAR(500), 
	category VARCHAR(50) NOT NULL, 
	layout_type VARCHAR(50) NOT NULL, 
	status VARCHAR(20) NOT NULL, 
	version VARCHAR(20) NOT NULL, 
	is_default BOOLEAN NOT NULL, 
	layout_config JSON NOT NULL, 
	theme_config JSON, 
	meta_info JSON, 
	created_by VARCHAR(36) NOT NULL, 
	created_at DATETIME DEFAULT CURRENT_TIMESTAMP, 
	updated_at DATETIME, tenant_id VARCHAR(36) REFERENCES tenants(id), render_engine JSON DEFAULT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(created_by) REFERENCES users (id)
);

-- ===== 显式索引（173 个，按名字母序）=====
CREATE INDEX IF NOT EXISTS idx_nav_menu_versions_is_active 
                ON nav_menu_versions(is_active);
CREATE INDEX IF NOT EXISTS idx_nav_menu_versions_version_number 
                ON nav_menu_versions(version_number DESC);
CREATE INDEX IF NOT EXISTS idx_nav_menus_component_key ON nav_menus(component_key);
CREATE INDEX IF NOT EXISTS idx_nav_menus_debug_scope ON nav_menus(debug_scope);
CREATE INDEX IF NOT EXISTS idx_nav_menus_scope ON nav_menus(scope);
CREATE INDEX IF NOT EXISTS idx_tenant_configs_tenant_id
            ON tenant_configs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenants_api_key
            ON tenants(api_key);
CREATE INDEX IF NOT EXISTS idx_tenants_plan_type
            ON tenants(plan_type);
CREATE INDEX IF NOT EXISTS idx_tenants_slug
            ON tenants(slug);
CREATE INDEX IF NOT EXISTS idx_tenants_status
            ON tenants(status);
CREATE INDEX IF NOT EXISTS idx_users_tenant_id
            ON users(tenant_id);
CREATE INDEX IF NOT EXISTS ix_agent_tool_name ON agent_tool_calls(tool);
CREATE INDEX IF NOT EXISTS ix_agent_tool_session ON agent_tool_calls(session_id);
CREATE INDEX IF NOT EXISTS ix_agent_tool_ts ON agent_tool_calls(ts);
CREATE INDEX IF NOT EXISTS ix_al_fp ON agent_lessons(fingerprint);
CREATE INDEX IF NOT EXISTS ix_al_ts ON agent_lessons(created_at);
CREATE INDEX IF NOT EXISTS ix_annotation_annotation_id ON model_annotations (annotation_id);
CREATE INDEX IF NOT EXISTS ix_annotation_deleted_at ON model_annotations (deleted_at);
CREATE INDEX IF NOT EXISTS ix_annotation_model_active ON model_annotations (model_id, deleted_at);
CREATE INDEX IF NOT EXISTS ix_annotation_model_id ON model_annotations (model_id);
CREATE INDEX IF NOT EXISTS ix_annotation_parent_id ON model_annotations (parent_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_annotation_sync_uuid ON model_annotations (sync_uuid);
CREATE INDEX IF NOT EXISTS ix_annotation_tenant_id ON model_annotations (tenant_id);
CREATE INDEX IF NOT EXISTS ix_ap_status ON agent_proposals(status);
CREATE INDEX IF NOT EXISTS ix_api_key_configs_category ON api_key_configs (category);
CREATE INDEX IF NOT EXISTS ix_api_key_configs_config_key ON api_key_configs (config_key);
CREATE INDEX IF NOT EXISTS ix_audit_logs_action ON audit_logs (action);
CREATE INDEX IF NOT EXISTS ix_audit_logs_created_at ON audit_logs (created_at);
CREATE INDEX IF NOT EXISTS ix_audit_logs_id ON audit_logs (id);
CREATE INDEX IF NOT EXISTS ix_audit_logs_target_id ON audit_logs (target_id);
CREATE INDEX IF NOT EXISTS ix_audit_logs_user_id ON audit_logs (user_id);
CREATE INDEX IF NOT EXISTS ix_cg_status ON change_gate_changes(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cg_sync ON change_gate_changes(sync_state, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cg_tier ON change_gate_changes(tier, updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_cge_change ON change_gate_events(change_id, ts DESC);
CREATE INDEX IF NOT EXISTS ix_conv_updated ON ai_conversations(updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_convert_tasks_model_id ON convert_tasks(model_id);
CREATE INDEX IF NOT EXISTS ix_convert_tasks_status ON convert_tasks (status);
CREATE UNIQUE INDEX IF NOT EXISTS ix_convert_tasks_task_id ON convert_tasks (task_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_dashboard_layout_owner_template ON dashboard_layouts (template_id, created_by);
CREATE INDEX IF NOT EXISTS ix_dashboard_layout_tenant ON dashboard_layouts (tenant_id, created_by);
CREATE INDEX IF NOT EXISTS ix_dashboard_layouts_created_by ON dashboard_layouts (created_by);
CREATE INDEX IF NOT EXISTS ix_dashboard_layouts_tenant_id ON dashboard_layouts (tenant_id);
CREATE INDEX IF NOT EXISTS ix_dev_activities_created_at ON dev_activities (created_at);
CREATE INDEX IF NOT EXISTS ix_dev_activities_item_id ON dev_activities (item_id);
CREATE INDEX IF NOT EXISTS ix_dev_attempts_item_id ON dev_attempts (item_id);
CREATE INDEX IF NOT EXISTS ix_dev_comments_item_id ON dev_comments (item_id);
CREATE INDEX IF NOT EXISTS ix_dev_evidence_item_id ON dev_evidence (item_id);
CREATE INDEX IF NOT EXISTS ix_dev_evidence_result ON dev_evidence (result);
CREATE INDEX IF NOT EXISTS ix_dev_items_created_at ON dev_items (created_at);
CREATE UNIQUE INDEX IF NOT EXISTS ix_dev_items_feature_key ON dev_items (feature_key);
CREATE INDEX IF NOT EXISTS ix_dev_items_kind ON dev_items (kind);
CREATE INDEX IF NOT EXISTS ix_dev_items_priority ON dev_items (priority);
CREATE INDEX IF NOT EXISTS ix_dev_items_project_id ON dev_items (project_id);
CREATE INDEX IF NOT EXISTS ix_dev_items_stage ON dev_items (stage);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_capture_session_id ON dev_model_runs (capture_session_id);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_created_at ON dev_model_runs (created_at);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_engine ON dev_model_runs (engine);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_family_key ON dev_model_runs (family_key);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_gate_status ON dev_model_runs (gate_status);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_import_uid ON dev_model_runs (import_uid);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_model_id ON dev_model_runs (model_id);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_parent_run_uid ON dev_model_runs (parent_run_uid);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_promotion_stage ON dev_model_runs (promotion_stage);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_status ON dev_model_runs (status);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_task_type ON dev_model_runs (task_type);
CREATE UNIQUE INDEX IF NOT EXISTS ix_dev_model_runs_uid ON dev_model_runs (uid);
CREATE INDEX IF NOT EXISTS ix_dev_model_runs_verdict ON dev_model_runs (verdict);
CREATE UNIQUE INDEX IF NOT EXISTS ix_dev_projects_key ON dev_projects ("key");
CREATE INDEX IF NOT EXISTS ix_dev_projects_status ON dev_projects (status);
CREATE INDEX IF NOT EXISTS ix_dev_relations_item_id ON dev_relations (item_id);
CREATE INDEX IF NOT EXISTS ix_dev_relations_target_item_id ON dev_relations (target_item_id);
CREATE INDEX IF NOT EXISTS ix_dev_tags_project_id ON dev_tags (project_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_effect_profiles_profile_key ON effect_profiles (profile_key);
CREATE INDEX IF NOT EXISTS ix_fe_last ON frontend_errors(last_seen);
CREATE INDEX IF NOT EXISTS ix_fe_status ON frontend_errors(status);
CREATE UNIQUE INDEX IF NOT EXISTS ix_gallery_layout_settings_key ON gallery_layout_settings ("key");
CREATE INDEX IF NOT EXISTS ix_hd_fp ON health_diagnoses(fingerprint);
CREATE INDEX IF NOT EXISTS ix_hd_ts ON health_diagnoses(created_at);
CREATE INDEX IF NOT EXISTS ix_health_runs_ts ON health_runs(ts);
CREATE UNIQUE INDEX IF NOT EXISTS ix_homepage_settings_key ON homepage_settings ("key");
CREATE INDEX IF NOT EXISTS ix_hs_expires ON health_silences(expires_at);
CREATE INDEX IF NOT EXISTS ix_llm_model_configs_user_id ON llm_model_configs (user_id);
CREATE INDEX IF NOT EXISTS ix_metric_series_datasource_id ON metric_series (datasource_id);
CREATE INDEX IF NOT EXISTS ix_metric_series_entity_id ON metric_series (entity_id);
CREATE INDEX IF NOT EXISTS ix_metric_series_lookup ON metric_series (entity_id, metric, ts);
CREATE INDEX IF NOT EXISTS ix_metric_series_metric ON metric_series (metric);
CREATE INDEX IF NOT EXISTS ix_metric_series_tenant_id ON metric_series (tenant_id);
CREATE INDEX IF NOT EXISTS ix_metric_series_ts ON metric_series (ts);
CREATE INDEX IF NOT EXISTS ix_model_assets_asset_type ON model_assets (asset_type);
CREATE INDEX IF NOT EXISTS ix_model_assets_model_id ON model_assets (model_id);
CREATE INDEX IF NOT EXISTS ix_model_assets_model_type ON model_assets (model_id, asset_type);
CREATE UNIQUE INDEX IF NOT EXISTS ix_model_categories_code ON model_categories (code);
CREATE INDEX IF NOT EXISTS ix_model_likes_model_id ON model_likes(model_id);
CREATE INDEX IF NOT EXISTS ix_model_likes_visitor_id ON model_likes(visitor_id);
CREATE INDEX IF NOT EXISTS ix_model_spatial_profiles_deleted_at ON model_spatial_profiles (deleted_at);
CREATE UNIQUE INDEX IF NOT EXISTS ix_model_spatial_profiles_model_id ON model_spatial_profiles (model_id);
CREATE INDEX IF NOT EXISTS ix_model_spatial_profiles_tenant_id ON model_spatial_profiles (tenant_id);
CREATE INDEX IF NOT EXISTS ix_msg_conv ON ai_messages(conversation_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS ix_official_repos_repo_key ON official_repos (repo_key);
CREATE INDEX IF NOT EXISTS ix_ops_jobs_created ON ops_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_runs_code ON ops_task_runs(code, started_at DESC);
CREATE INDEX IF NOT EXISTS ix_ops_runs_started ON ops_task_runs(started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_profile_owner_model ON orbit_capture_profiles (created_by, model_key);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_profile_tenant ON orbit_capture_profiles (tenant_id, created_by);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_profiles_created_by ON orbit_capture_profiles (created_by);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_profiles_deleted_at ON orbit_capture_profiles (deleted_at);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_profiles_tenant_id ON orbit_capture_profiles (tenant_id);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_session_owner_created ON orbit_capture_sessions (created_by, created_at);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_session_profile ON orbit_capture_sessions (profile_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_sessions_capture_token ON orbit_capture_sessions (capture_token);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_sessions_created_at ON orbit_capture_sessions (created_at);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_sessions_created_by ON orbit_capture_sessions (created_by);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_sessions_family_key ON orbit_capture_sessions (family_key);
CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_sessions_import_uid ON orbit_capture_sessions (import_uid);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_sessions_profile_id ON orbit_capture_sessions (profile_id);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_sessions_status ON orbit_capture_sessions (status);
CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_user_state_created_by ON orbit_capture_user_state (created_by);
CREATE INDEX IF NOT EXISTS ix_orbit_capture_user_state_tenant_id ON orbit_capture_user_state (tenant_id);
CREATE INDEX IF NOT EXISTS ix_page_seen ON page_sessions(last_seen DESC);
CREATE INDEX IF NOT EXISTS ix_page_versions_page_id ON page_versions (page_id);
CREATE INDEX IF NOT EXISTS ix_pages_tenant_id ON pages (tenant_id);
CREATE INDEX IF NOT EXISTS ix_panel_template_active ON panel_templates (deleted_at, sort_order);
CREATE INDEX IF NOT EXISTS ix_panel_templates_deleted_at ON panel_templates (deleted_at);
CREATE UNIQUE INDEX IF NOT EXISTS ix_panel_templates_template_id ON panel_templates (template_id);
CREATE INDEX IF NOT EXISTS ix_panel_templates_tenant_id ON panel_templates (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_registered_components_component_type ON registered_components (component_type);
CREATE INDEX IF NOT EXISTS ix_render_engines_engine_key ON render_engines (engine_key);
CREATE INDEX IF NOT EXISTS ix_render_engines_engine_kind ON render_engines (engine_kind);
CREATE INDEX IF NOT EXISTS ix_scene_annotation_scene_kind ON scene_annotations (scene_id, kind, deleted_at);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_annotation_id ON scene_annotations (annotation_id);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_deleted_at ON scene_annotations (deleted_at);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_instance_id ON scene_annotations (instance_id);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_kind ON scene_annotations (kind);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_model_id ON scene_annotations (model_id);
CREATE INDEX IF NOT EXISTS ix_scene_annotations_scene_id ON scene_annotations (scene_id);
CREATE INDEX IF NOT EXISTS ix_scene_instance_order ON scene_instances (scene_id, sort_order);
CREATE INDEX IF NOT EXISTS ix_scene_instances_category ON scene_instances (category);
CREATE INDEX IF NOT EXISTS ix_scene_instances_instance_id ON scene_instances (instance_id);
CREATE INDEX IF NOT EXISTS ix_scene_instances_model_id ON scene_instances (model_id);
CREATE INDEX IF NOT EXISTS ix_scene_instances_scene_id ON scene_instances (scene_id);
CREATE INDEX IF NOT EXISTS ix_scene_owner_active ON scenes (created_by, deleted_at);
CREATE INDEX IF NOT EXISTS ix_scene_status_active ON scenes (status, deleted_at);
CREATE INDEX IF NOT EXISTS ix_scene_templates_name ON scene_templates (name);
CREATE INDEX IF NOT EXISTS ix_scene_templates_status ON scene_templates (status);
CREATE INDEX IF NOT EXISTS ix_scenes_created_by ON scenes (created_by);
CREATE INDEX IF NOT EXISTS ix_scenes_deleted_at ON scenes (deleted_at);
CREATE INDEX IF NOT EXISTS ix_scenes_room_model_id ON scenes (room_model_id);
CREATE INDEX IF NOT EXISTS ix_scenes_slug ON scenes (slug);
CREATE INDEX IF NOT EXISTS ix_scenes_status ON scenes (status);
CREATE INDEX IF NOT EXISTS ix_scenes_tenant_id ON scenes (tenant_id);
CREATE INDEX IF NOT EXISTS ix_spatial_profile_active ON model_spatial_profiles (model_id, deleted_at);
CREATE INDEX IF NOT EXISTS ix_stage_jobs_status ON stage_jobs (status);
CREATE INDEX IF NOT EXISTS ix_stage_jobs_user_id ON stage_jobs (user_id);
CREATE INDEX IF NOT EXISTS ix_stage_jobs_user_status ON stage_jobs (user_id, status);
CREATE INDEX IF NOT EXISTS ix_supersplat_tasks_model_id ON supersplat_tasks (model_id);
CREATE INDEX IF NOT EXISTS ix_template_slots_template_id ON template_slots (template_id);
CREATE INDEX IF NOT EXISTS ix_template_versions_template_id ON template_versions (template_id);
CREATE INDEX IF NOT EXISTS ix_tenant_engine_policy_engine_key ON tenant_engine_policy (engine_key);
CREATE INDEX IF NOT EXISTS ix_tenant_engine_policy_tenant_id ON tenant_engine_policy (tenant_id);
CREATE INDEX IF NOT EXISTS ix_tr_stars ON tech_radar(stars DESC);
CREATE INDEX IF NOT EXISTS ix_trh_repo ON tech_radar_history(repo_full_name, fetched_at DESC);
CREATE INDEX IF NOT EXISTS ix_trh_time ON tech_radar_history(fetched_at DESC);
CREATE INDEX IF NOT EXISTS ix_trt_cat ON tech_radar_tags(category);
CREATE INDEX IF NOT EXISTS ix_twin_datasource_owner ON twin_datasources (tenant_id, created_by);
CREATE INDEX IF NOT EXISTS ix_twin_datasources_created_by ON twin_datasources (created_by);
CREATE INDEX IF NOT EXISTS ix_twin_datasources_tenant_id ON twin_datasources (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_user_quotas_user_id ON user_quotas (user_id);
CREATE INDEX IF NOT EXISTS ix_user_settings_user_id ON user_settings (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email ON users (email);
CREATE UNIQUE INDEX IF NOT EXISTS ix_users_username ON users (username);
CREATE INDEX IF NOT EXISTS ix_website_templates_name ON website_templates (name);
CREATE INDEX IF NOT EXISTS ix_website_templates_status ON website_templates (status);
