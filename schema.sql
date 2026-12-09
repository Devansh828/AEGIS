-- =============================================================================
-- AEGIS Security Platform — Redesigned Normalized Neon PostgreSQL Schema (11 Tables)
-- Architecture: Clean From-Scratch Relational Schema (Zero Dead Tables or Stubs)
-- Target: Neon Serverless Postgres (PostgreSQL 15 / 16)
--
-- TABLES (Dependency Order):
--   1.  users                (Auth identity & E2EE keypair backup)
--   2.  workspaces           (Team tenancy & inline JSONB baseline policies)
--   3.  workspace_members    (Roster, roles, invites & per-member key envelopes)
--   4.  workspace_projects   (Logical API groupings per workspace)
--   5.  workspace_apis       (Registered API inventory linked to projects)
--   6.  scheduled_scans      (Recurring timezone-aware scan definitions)
--   7.  scans                (Unified ad-hoc, OpenAPI, & scheduled executions)
--   8.  findings             (Normalized security vulnerabilities per scan)
--   9.  workspace_incidents  (Security incidents + inline JSONB comments)
--  10.  workspace_tasks      (Assignable remediation tasks)
--  11.  workspace_messages   (Real-time WebSocket briefing chat & E2EE ciphertext)
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";   -- gen_random_uuid()

-- =============================================================================
-- 1. users
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.users (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    email                 VARCHAR(255)    NOT NULL UNIQUE CHECK (char_length(trim(email)) BETWEEN 3 AND 255),
    full_name             VARCHAR(150),
    password_hash         VARCHAR(255),
    avatar_url            TEXT,
    provider              VARCHAR(32)     NOT NULL DEFAULT 'local',
    e2ee_public_key       TEXT,
    e2ee_encrypted_backup TEXT,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (lower(email));

-- =============================================================================
-- 2. workspaces
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspaces (
    id          UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(120)    NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
    slug        VARCHAR(160)    NOT NULL UNIQUE CHECK (char_length(trim(slug)) BETWEEN 1 AND 160),
    description TEXT,
    owner_id    UUID            NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    policies    JSONB           NOT NULL DEFAULT '[]'::jsonb,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner_id ON public.workspaces (owner_id);

-- =============================================================================
-- 3. workspace_members
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_members (
    id              UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    user_id         UUID            REFERENCES public.users(id) ON DELETE CASCADE,
    email           VARCHAR(255)    NOT NULL,
    role            VARCHAR(32)     NOT NULL DEFAULT 'security_analyst'
                        CHECK (role IN ('owner', 'admin', 'security_analyst', 'member', 'developer', 'auditor', 'viewer')),
    status          VARCHAR(20)     NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'invited')),
    invited_by      UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    key_envelopes   JSONB           NOT NULL DEFAULT '[]'::jsonb,
    joined_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT uq_workspace_members_workspace_email UNIQUE (workspace_id, email)
);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON public.workspace_members (workspace_id, user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_email ON public.workspace_members (lower(email));

-- =============================================================================
-- 4. workspace_projects
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_projects (
    id              UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    name            VARCHAR(160)    NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
    slug            VARCHAR(180)    NOT NULL,
    description     TEXT,
    status          VARCHAR(20)     NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'archived')),
    created_by      UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT uq_workspace_projects_slug UNIQUE (workspace_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_workspace_projects_ws ON public.workspace_projects (workspace_id, status);

-- =============================================================================
-- 5. workspace_apis
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_apis (
    id                  UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id        UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    project_id          UUID            REFERENCES public.workspace_projects(id) ON DELETE SET NULL,
    name                VARCHAR(180)    NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 180),
    base_url            VARCHAR(2048)   NOT NULL CHECK (char_length(trim(base_url)) >= 8),
    provider            VARCHAR(120),
    category            VARCHAR(64),
    environment         VARCHAR(32)     NOT NULL DEFAULT 'development'
                            CHECK (environment IN ('development', 'staging', 'production', 'custom')),
    custom_environment  VARCHAR(80),
    project_name        VARCHAR(160),
    status              VARCHAR(20)     NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'archived')),
    created_by          UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_apis_workspace ON public.workspace_apis (workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_workspace_apis_project ON public.workspace_apis (project_id);

-- =============================================================================
-- 6. scheduled_scans
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.scheduled_scans (
    id               UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    api_id           UUID            NOT NULL REFERENCES public.workspace_apis(id) ON DELETE CASCADE,
    created_by       UUID            NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    name             VARCHAR(160)    NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 160),
    url              VARCHAR(2048)   NOT NULL,
    cadence          VARCHAR(16)     NOT NULL CHECK (cadence IN ('daily', 'weekly', 'interval')),
    local_time       VARCHAR(5)      NOT NULL DEFAULT '02:00',
    weekday          INTEGER         CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6),
    interval_minutes INTEGER         CHECK (interval_minutes IS NULL OR interval_minutes BETWEEN 15 AND 10080),
    timezone_name    VARCHAR(64)     NOT NULL DEFAULT 'UTC',
    enabled          BOOLEAN         NOT NULL DEFAULT true,
    next_run_at      TIMESTAMPTZ     NOT NULL,
    last_run_at      TIMESTAMPTZ,
    lease_until      TIMESTAMPTZ,
    created_at       TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_scans_due ON public.scheduled_scans (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_scans_workspace ON public.scheduled_scans (workspace_id, created_at DESC);

-- =============================================================================
-- 7. scans
-- Unified table for ad-hoc, OpenAPI, & scheduled scan executions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.scans (
    id                  UUID                PRIMARY KEY DEFAULT gen_random_uuid(),
    url                 VARCHAR(2048)       NOT NULL,
    hostname            VARCHAR(253)        NOT NULL,
    status              VARCHAR(32)         NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'running', 'completed', 'failed')),
    started_at          TIMESTAMPTZ         NOT NULL DEFAULT now(),
    completed_at        TIMESTAMPTZ,
    duration_ms         DOUBLE PRECISION,
    assessment_score    DOUBLE PRECISION    CHECK (assessment_score IS NULL OR assessment_score BETWEEN 0 AND 100),
    earned_points       DOUBLE PRECISION,
    assessed_points     DOUBLE PRECISION,
    assessment_coverage DOUBLE PRECISION,
    passed_checks       INTEGER             NOT NULL DEFAULT 0,
    failed_checks       INTEGER             NOT NULL DEFAULT 0,
    warning_checks      INTEGER             NOT NULL DEFAULT 0,
    inconclusive_checks INTEGER             NOT NULL DEFAULT 0,
    highest_severity    VARCHAR(32)         CHECK (highest_severity IS NULL OR highest_severity IN ('critical', 'high', 'medium', 'low', 'informational')),
    result_json         TEXT,
    error_message       TEXT,
    user_id             UUID                REFERENCES public.users(id) ON DELETE SET NULL,
    user_email          VARCHAR(255),
    workspace_id        UUID                REFERENCES public.workspaces(id) ON DELETE SET NULL,
    schedule_id         UUID                REFERENCES public.scheduled_scans(id) ON DELETE SET NULL,
    scheduled_for       TIMESTAMPTZ,
    execution_attempts  INTEGER             NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_scans_workspace_started ON public.scans (workspace_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_user_started ON public.scans (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scans_schedule ON public.scans (schedule_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_scans_schedule_slot
    ON public.scans (schedule_id, scheduled_for)
    WHERE schedule_id IS NOT NULL;

-- =============================================================================
-- 8. findings
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.findings (
    id              UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    scan_id         UUID            NOT NULL REFERENCES public.scans(id) ON DELETE CASCADE,
    title           VARCHAR(256)    NOT NULL,
    category        VARCHAR(64)     NOT NULL,
    severity        VARCHAR(32)     NOT NULL
                        CHECK (severity IN ('critical', 'high', 'medium', 'low', 'informational')),
    confidence      VARCHAR(32)     NOT NULL DEFAULT 'possible'
                        CHECK (confidence IN ('confirmed', 'likely', 'possible', 'inconclusive')),
    status          VARCHAR(32)     NOT NULL DEFAULT 'fail'
                        CHECK (status IN ('fail', 'warning', 'pass', 'inconclusive')),
    evidence        TEXT,
    description     TEXT,
    why_it_matters  TEXT,
    remediation     TEXT,
    rule_reference  VARCHAR(256),
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_findings_scan_id ON public.findings (scan_id);

-- =============================================================================
-- 9. workspace_incidents
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_incidents (
    id                  UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id        UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    api_id              UUID            REFERENCES public.workspace_apis(id) ON DELETE SET NULL,
    related_scan_id     UUID            REFERENCES public.scans(id) ON DELETE SET NULL,
    title               VARCHAR(240)    NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 240),
    description         TEXT,
    severity            VARCHAR(32)     NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
    status              VARCHAR(32)     NOT NULL DEFAULT 'open'
                            CHECK (status IN ('open', 'acknowledged', 'investigating', 'remediation_in_progress', 'resolved', 'closed', 'accepted_risk')),
    assigned_to         UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    comments            JSONB           NOT NULL DEFAULT '[]'::jsonb,
    resolution_notes    TEXT,
    created_by          UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    resolved_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_incidents_queue ON public.workspace_incidents (workspace_id, status, severity);

-- =============================================================================
-- 10. workspace_tasks
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_tasks (
    id              UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    title           VARCHAR(240)    NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 240),
    description     TEXT,
    status          VARCHAR(32)     NOT NULL DEFAULT 'todo'
                        CHECK (status IN ('todo', 'in_progress', 'completed', 'cancelled')),
    priority        VARCHAR(32)     NOT NULL DEFAULT 'medium'
                        CHECK (priority IN ('critical', 'high', 'medium', 'low')),
    assigned_to     UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    assigned_email  VARCHAR(255),
    created_by      UUID            REFERENCES public.users(id) ON DELETE SET NULL,
    due_date        TIMESTAMPTZ,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_tasks_ws ON public.workspace_tasks (workspace_id, status, created_at DESC);

-- =============================================================================
-- 11. workspace_messages
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.workspace_messages (
    id                UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      UUID            NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
    sender_id         UUID            NOT NULL,
    sender_email      VARCHAR(255)    NOT NULL,
    sender_name       VARCHAR(150),
    content           TEXT            NOT NULL DEFAULT '',
    ciphertext        TEXT,
    iv                VARCHAR(64),
    key_version       INTEGER         NOT NULL DEFAULT 1,
    encryption_alg    VARCHAR(32),
    is_encrypted      BOOLEAN         NOT NULL DEFAULT false,
    reply_to_id       UUID,
    reply_preview     VARCHAR(280),
    reply_sender_name VARCHAR(150),
    delivered_to      TEXT            NOT NULL DEFAULT '[]',
    read_by           TEXT            NOT NULL DEFAULT '[]',
    created_at        TIMESTAMPTZ     NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workspace_messages_ws_created ON public.workspace_messages (workspace_id, created_at DESC);

-- =============================================================================
-- AUTO-UPDATE TRIGGERS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'workspaces',
        'workspace_projects',
        'workspace_apis',
        'workspace_incidents',
        'workspace_tasks'
    ] LOOP
        EXECUTE format(
            'DROP TRIGGER IF EXISTS trg_set_updated_at ON public.%I;
             CREATE TRIGGER trg_set_updated_at
             BEFORE UPDATE ON public.%I
             FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();',
            t, t
        );
    END LOOP;
END;
$$;

COMMIT;
