-- Rollback of migration 024: chat_sessions.channel_id and widget_id back to ON DELETE SET NULL
-- (RETENTION_FIX). With it, deleting a channel with channel chats, or a channel-less widget with
-- widget chats, fails chat_session_context_check again.
-- Idempotent the same way as 024: the FK is found by table and column, left alone when it already
-- has ON DELETE SET NULL / ON UPDATE CASCADE, otherwise dropped and re-added under the same name.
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
      IF con.confdeltype = 'n' AND con.confupdtype = 'c' THEN
        done := TRUE;
      ELSE
        con_name := con.conname;
        EXECUTE format('ALTER TABLE public.chat_sessions DROP CONSTRAINT %I', con.conname);
      END IF;
    END LOOP;
    IF NOT done THEN
      EXECUTE format(
        'ALTER TABLE public.chat_sessions ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON UPDATE CASCADE ON DELETE SET NULL',
        COALESCE(con_name, 'chat_sessions_' || fk[1][1] || '_fkey'), fk[1][1], fk[1][2]);
    END IF;
  END LOOP;
END $$;
