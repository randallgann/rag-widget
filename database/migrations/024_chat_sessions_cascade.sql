-- Migration: chat sessions go with their channel or widget (RETENTION_FIX)
-- Version: 024
-- Date: 2026-12-17
-- Description: docs/milestones/RETENTION_FIX.md §1 (R1) in llmexpert-platform.
--
--              chat_sessions.channel_id was ON DELETE SET NULL. A channel chat has no widget_id, so the
--              SET NULL left a row that fails chat_session_context_check (channel_id OR widget_id), and
--              Postgres refused the whole DELETE on channels: the x402 retention sweep and any dashboard
--              delete of a channel with chat history failed. The FK now cascades; chat_messages already
--              cascade from chat_sessions, so a channel delete removes its sessions and their messages.
--
--              R2 (owner, 2026-12-17): chat_sessions.widget_id cascades the same way. A widget chat on a
--              channel-less widget has no channel_id, so a direct widget delete failed the same CHECK;
--              now a widget delete removes that widget's sessions and messages.
--
--              Idempotent: the FK is found by table and column in pg_constraint (its name is read, not
--              assumed) and left alone when it already cascades on delete and update. Otherwise it is
--              dropped and re-added under the same name. One (column, referenced table) pair per FK.

DO $$
DECLARE
  fk TEXT[];
  fks TEXT[][] := ARRAY[
    ['channel_id', 'channels'],
    ['widget_id', 'widgets']
  ];
  i INT;
  con RECORD;
  con_name TEXT;
  done BOOLEAN;
BEGIN
  FOR i IN 1 .. array_length(fks, 1) LOOP
    fk := fks[i:i][1:2];
    con_name := NULL;
    done := FALSE;
    FOR con IN
      SELECT c.conname, c.confdeltype, c.confupdtype
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f'
         AND c.conrelid = 'public.chat_sessions'::regclass
         AND c.confrelid = format('public.%I', fk[1][2])::regclass
         AND array_length(c.conkey, 1) = 1
         AND a.attname = fk[1][1]
    LOOP
      IF con.confdeltype = 'c' AND con.confupdtype = 'c' THEN
        done := TRUE;
      ELSE
        con_name := con.conname;
        EXECUTE format('ALTER TABLE public.chat_sessions DROP CONSTRAINT %I', con.conname);
      END IF;
    END LOOP;
    IF NOT done THEN
      EXECUTE format(
        'ALTER TABLE public.chat_sessions ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON UPDATE CASCADE ON DELETE CASCADE',
        COALESCE(con_name, 'chat_sessions_' || fk[1][1] || '_fkey'), fk[1][1], fk[1][2]);
    END IF;
  END LOOP;
END $$;
