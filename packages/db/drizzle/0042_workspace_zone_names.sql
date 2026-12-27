-- Una zona horaria se guarda por su nombre (ADR 0232). Un desfase de horas enteras que ya esté
-- guardado pasa al nombre que dice lo mismo: en los nombres `Etc/GMT` el signo va al revés. Los
-- desfases con minutos no tienen nombre equivalente y quedan como están hasta que alguien elija.
UPDATE "workspace"
SET "timezone" = CASE
    WHEN substring("timezone" from 2 for 2)::int = 0 THEN 'Etc/UTC'
    WHEN left("timezone", 1) = '+' THEN 'Etc/GMT-' || substring("timezone" from 2 for 2)::int
    ELSE 'Etc/GMT+' || substring("timezone" from 2 for 2)::int
  END
WHERE "timezone" ~ '^\+(0[0-9]|1[0-4])(:?00)?$'
   OR "timezone" ~ '^[-−](0[0-9]|1[0-2])(:?00)?$';
