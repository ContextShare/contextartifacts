import { sql, type SQL } from 'drizzle-orm';
import type { SearchFilters } from '@/lib/search-filters';

export function artifactResults(
  owner: string, account: boolean, visible: SQL, filters: SearchFilters, match: (field: SQL) => SQL,
): SQL {
  const files = account ? sql`
    SELECT f.id::text AS id, f.name AS title, f.updated_at AS activity, tasks.id AS task_id, NULL::text AS session_id
    FROM task_assets f JOIN tasks ON tasks.id=f.task_id
    WHERE f.owner_user_id=${owner} AND tasks.owner_user_id=${owner} AND (${filters.tasks ?? sql`true`})
      AND ${match(sql`f.name`)}
    UNION ALL` : sql``;
  return sql`${files}
    SELECT a.id, a.filename AS title, a.created_at AS activity, NULL::text AS task_id, sessions.id AS session_id
    FROM attachments a JOIN messages m ON m.id=a.message_id AND m.session_id=a.session_id
    JOIN sessions ON sessions.id=a.session_id
    WHERE NOT sessions.archived AND (${visible}) AND ${match(sql`a.filename`)}`;
}
