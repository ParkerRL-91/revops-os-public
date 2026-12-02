WITH gtm_orgs AS (
	SELECT org_id FROM "gtm_plays"
	UNION SELECT org_id FROM "gtm_play_runs"
	UNION SELECT org_id FROM "gtm_monitors"
	UNION SELECT org_id FROM "gtm_sources"
	UNION SELECT org_id FROM "gtm_lists"
	UNION SELECT org_id FROM "gtm_credit_ledger"
),
targets AS (
	SELECT
		o.id,
		(CASE WHEN jsonb_typeof(o.org_config) = 'object' THEN o.org_config ELSE '{}'::jsonb END)
		|| jsonb_build_object(
			'modules',
			'{"quotingPricing": false, "quotingPriceBook": false}'::jsonb
			|| (CASE WHEN jsonb_typeof(o.org_config -> 'modules') = 'object' THEN o.org_config -> 'modules' ELSE '{}'::jsonb END)
			|| jsonb_build_object(
				'enabled',
				'{"revops": true, "quoting": false}'::jsonb
				|| (CASE WHEN jsonb_typeof(o.org_config -> 'modules' -> 'enabled') = 'object' THEN o.org_config -> 'modules' -> 'enabled' ELSE '{}'::jsonb END)
				|| '{"gtm": true}'::jsonb
			)
		) AS next_config
	FROM "organizations" o
	WHERE o.id IN (SELECT org_id FROM gtm_orgs)
		AND COALESCE(o.org_config #> '{modules,enabled,gtm}', 'null'::jsonb) <> 'true'::jsonb
),
updated AS (
	UPDATE "organizations" o
	SET org_config = t.next_config, updated_at = now()
	FROM targets t
	WHERE o.id = t.id
	RETURNING o.id AS org_id, t.next_config -> 'modules' AS modules
)
INSERT INTO "org_config_revisions" (org_id, section_key, config, version)
SELECT
	u.org_id,
	'modules',
	u.modules,
	COALESCE((SELECT max(r.version) FROM "org_config_revisions" r WHERE r.org_id = u.org_id AND r.section_key = 'modules'), 0) + 1
FROM updated u;
