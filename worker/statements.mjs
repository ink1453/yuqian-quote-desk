export const statements = {
  session_role: { types: ["text"], sql: `
      SELECT access_level FROM assistant_access
       WHERE session_hash = ? AND revoked_at IS NULL AND (session_hash IS NOT NULL AND (session_expires_at IS NULL OR session_expires_at > CURRENT_TIMESTAMP))
    ` },
  workspace_token: { types: ["int"], sql: `
      SELECT token FROM workspace_identity WHERE id = ?
    ` },
  create_workspace: { types: ["int", "text"], sql: `
      INSERT INTO workspace_identity (id, token) VALUES (?, ?) ON CONFLICT (id) DO NOTHING RETURNING id
    ` },
  claim_invite: { types: ["text", "text"], sql: `
      UPDATE assistant_access
       SET invitation_hash = NULL, session_hash = ?,
           session_expires_at = NULL
     WHERE invitation_hash = ? AND revoked_at IS NULL AND invitation_expires_at > CURRENT_TIMESTAMP
    RETURNING access_level
    ` },
  end_session: { types: ["text"], sql: `
      UPDATE assistant_access SET session_hash = NULL, revoked_at = CURRENT_TIMESTAMP
       WHERE session_hash = ? AND revoked_at IS NULL
      RETURNING id
    ` },
  active_invites: { types: [], sql: `
      SELECT id, label, access_level, invitation_expires_at, session_expires_at,
        CASE
          WHEN revoked_at IS NOT NULL THEN '已撤销'
          WHEN (session_hash IS NOT NULL AND (session_expires_at IS NULL OR session_expires_at > CURRENT_TIMESTAMP)) THEN '已登录'
          WHEN invitation_hash IS NOT NULL AND invitation_expires_at > CURRENT_TIMESTAMP THEN '待领取'
          ELSE '已失效'
        END AS status
      FROM assistant_access WHERE revoked_at IS NULL AND
        ((session_hash IS NOT NULL AND (session_expires_at IS NULL OR session_expires_at > CURRENT_TIMESTAMP)) OR (invitation_hash IS NOT NULL AND invitation_expires_at > CURRENT_TIMESTAMP))
      ORDER BY id DESC
    ` },
  add_invite: { types: ["text", "text", "text"], sql: `
      INSERT INTO assistant_access (label, invitation_hash, invitation_expires_at, access_level)
      VALUES (?, ?, CURRENT_TIMESTAMP + interval '1 day', ?)
      RETURNING id, label, invitation_expires_at, access_level
    ` },
  revoke_invite: { types: ["int"], sql: `
      UPDATE assistant_access
         SET invitation_hash = NULL, session_hash = NULL, revoked_at = CURRENT_TIMESTAMP
       WHERE id = ? AND revoked_at IS NULL
      RETURNING id
    ` },
  week_queue: { types: ["text"], sql: `
      SELECT * FROM quotes WHERE week = ? ORDER BY id
    ` },
  add_entries: { types: ["text", "text", "text", "text"], sql: `
      WITH incoming AS (
        SELECT * FROM jsonb_to_recordset(?::jsonb) AS r(sku text, name text, region text,
          system_price double precision, previous_quote double precision, params jsonb)
      )
      INSERT INTO quotes (week, sku, name, region, system_price, previous_quote, params)
      SELECT ?, i.sku, i.name, i.region, i.system_price, i.previous_quote,
             COALESCE((SELECT q.params FROM quotes q WHERE q.sku=i.sku AND q.region=i.region
                       AND q.week < ? ORDER BY q.week DESC LIMIT 1), ?::jsonb)
             || i.params || jsonb_build_object('boxPrice', i.params -> 'boxPrice')
        FROM incoming i
      ON CONFLICT (week, sku, region) DO NOTHING
      RETURNING id
    ` },
  mark_quote: { types: ["int", "int", "int"], sql: `
      UPDATE quotes
         SET no_quote = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND version = ?
      RETURNING *
    ` },
  entry: { types: ["int"], sql: `
      SELECT * FROM quotes WHERE id = ?
    ` },
  edit_entry: { types: ["text", "text", "text", "float8", "float8", "text", "text", "text", "int", "int"], sql: `
      UPDATE quotes
         SET sku = ?, name = ?, region = ?, system_price = ?, previous_quote = ?, params = ?::jsonb,
             quote = NULL, quoted_data_version = NULL,
             no_quote = CASE WHEN sku <> ? OR region <> ? THEN 0 ELSE no_quote END,
             version = version + 1, data_version = data_version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND version = ?
      RETURNING *
    ` },
  check_quotes: { types: ["text", "text"], sql: `
      SELECT id, sku, region, params, data_version, no_quote FROM quotes
       WHERE week = ? AND id IN (SELECT (value ->> 'id')::integer FROM jsonb_array_elements(?::jsonb))
    ` },
  save_quotes: { types: ["text", "text"], sql: `
      WITH incoming AS (
        SELECT * FROM jsonb_to_recordset(?::jsonb) AS r(id int, sku text, region text,
          price double precision, "dataVersion" int)
      )
      UPDATE quotes q SET quote = i.price, quoted_data_version = data_version,
          version = version + 1, updated_at = CURRENT_TIMESTAMP
      FROM incoming i WHERE q.week = ? AND q.no_quote = 0 AND q.id = i.id
        AND q.sku = i.sku AND q.region = i.region AND q.data_version = i."dataVersion"
      RETURNING q.*
    ` },
};
