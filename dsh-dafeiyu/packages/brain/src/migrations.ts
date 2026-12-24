export const migrations = [
  {
    version: 1,
    sql: `
CREATE TABLE brain_roster_people (
  person_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, org_name TEXT NOT NULL, is_owner INTEGER NOT NULL
);
CREATE TABLE brain_roster_identities (
  identity_id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES brain_roster_people, platform TEXT NOT NULL,
  account_id TEXT NOT NULL, external_sender_id TEXT NOT NULL, display_name TEXT NOT NULL, confirmed INTEGER NOT NULL,
  UNIQUE(platform,account_id,external_sender_id)
);
CREATE TABLE brain_identity_suggestions (
  candidate_identity_id TEXT NOT NULL REFERENCES brain_roster_identities(identity_id), target_person_id TEXT NOT NULL REFERENCES brain_roster_people,
  reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(candidate_identity_id,target_person_id)
);
CREATE TABLE brain_roster_roles (
  person_id TEXT NOT NULL REFERENCES brain_roster_people, role_title TEXT NOT NULL, authority_scope TEXT NOT NULL,
  valid_from TEXT NOT NULL, valid_to TEXT, PRIMARY KEY(person_id,role_title,authority_scope,valid_from)
);
CREATE TABLE brain_member_profiles (
  person_id TEXT NOT NULL REFERENCES brain_roster_people, fact_type TEXT NOT NULL, content TEXT NOT NULL,
  source_namespace TEXT NOT NULL, source_record_id TEXT NOT NULL, source_ref TEXT NOT NULL, evidence_status TEXT NOT NULL,
  PRIMARY KEY(person_id,fact_type,content,source_namespace,source_record_id)
);
CREATE TABLE brain_shared_matters (
  matter_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, title TEXT NOT NULL, aliases_json TEXT NOT NULL,
  category TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL, board_visible INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX brain_group_titles ON brain_shared_matters(group_id,title,status);
CREATE TABLE brain_project_sources (
  matter_id TEXT NOT NULL REFERENCES brain_shared_matters, title_key TEXT NOT NULL,
  namespace TEXT NOT NULL, record_id TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(matter_id,title_key,namespace,record_id,revision)
);
CREATE INDEX brain_project_evidence ON brain_project_sources(title_key,namespace,record_id,revision);
CREATE TABLE brain_owner_decisions (
  matter_id TEXT NOT NULL REFERENCES brain_shared_matters, field_name TEXT NOT NULL, namespace TEXT NOT NULL, record_id TEXT NOT NULL,
  value_json TEXT NOT NULL, PRIMARY KEY(matter_id,field_name,namespace,record_id)
);
CREATE TABLE brain_matter_fields (
  matter_id TEXT NOT NULL REFERENCES brain_shared_matters, field_name TEXT NOT NULL, value_json TEXT NOT NULL,
  confidence_level TEXT NOT NULL, source_namespace TEXT NOT NULL, source_record_id TEXT NOT NULL, source_ref TEXT NOT NULL,
  evidence_status TEXT NOT NULL, PRIMARY KEY(matter_id,field_name)
);
CREATE TABLE brain_matter_field_history (
  matter_id TEXT NOT NULL REFERENCES brain_shared_matters, field_name TEXT NOT NULL, source_namespace TEXT NOT NULL,
  source_record_id TEXT NOT NULL, value_json TEXT NOT NULL, confidence_level TEXT NOT NULL, source_ref TEXT NOT NULL,
  evidence_status TEXT NOT NULL, PRIMARY KEY(matter_id,field_name,source_namespace,source_record_id)
);
CREATE TABLE brain_matter_conflicts (
  conflict_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL REFERENCES brain_shared_matters, field_name TEXT NOT NULL,
  description TEXT NOT NULL, source_refs_json TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE brain_group_local_projects (
  scope_key TEXT NOT NULL, project_slug TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, source_refs_json TEXT NOT NULL,
  PRIMARY KEY(scope_key,project_slug)
);
CREATE TABLE brain_shared_todos (
  todo_id TEXT PRIMARY KEY, matter_id TEXT REFERENCES brain_shared_matters, ownership TEXT NOT NULL CHECK(ownership IN ('mine','team')),
  assignee_person_id TEXT, title TEXT NOT NULL, due_at TEXT, priority TEXT NOT NULL, status TEXT NOT NULL,
  source_namespace TEXT NOT NULL, source_record_id TEXT NOT NULL, source_ref TEXT NOT NULL, evidence_status TEXT NOT NULL,
  reminder_scheduled INTEGER NOT NULL DEFAULT 0, UNIQUE(ownership,title,source_namespace,source_record_id)
);
CREATE TABLE brain_pending_memories (
  candidate_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL REFERENCES brain_shared_matters, category TEXT NOT NULL,
  content TEXT NOT NULL, reason TEXT NOT NULL, source_refs_json TEXT NOT NULL, status TEXT NOT NULL,
  created_at TEXT NOT NULL, decided_at TEXT, delivered_bank TEXT
);
CREATE TABLE brain_markdown_dirty (view_key TEXT PRIMARY KEY, generation INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notify_owner_notifications (
  notification_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, version INTEGER NOT NULL, urgency TEXT NOT NULL,
  matter_id TEXT, reason TEXT NOT NULL, summary_json TEXT NOT NULL, fallback_body TEXT NOT NULL, rendered_body TEXT,
  dispatch_status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT NOT NULL, created_at TEXT NOT NULL, dispatched_at TEXT,
  UNIQUE(event_id,version)
);`,
  }, {
    version: 2,
    sql: `CREATE TABLE brain_coord_thread_state (
      id INTEGER PRIMARY KEY CHECK(id = 1), generation INTEGER NOT NULL DEFAULT 1,
      turn_count INTEGER NOT NULL DEFAULT 0, last_prompt_tokens INTEGER NOT NULL DEFAULT 0,
      rolled_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE brain_coord_thread_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, generation INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX brain_coord_msgs_gen ON brain_coord_thread_messages(generation,seq);`
  }, {
    version: 3,
    sql: `ALTER TABLE brain_shared_todos ADD COLUMN assignee_name TEXT;
      ALTER TABLE brain_matter_field_history ADD COLUMN intent TEXT;`
  },
];
