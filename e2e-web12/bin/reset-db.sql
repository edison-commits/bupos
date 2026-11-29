-- WEB-11 clean-slate leg (card t_43dd7c3b): drop + recreate the sandbox DB.
-- Run: docker exec -i code-postgres-1 psql -U postgres < e2e-web11/bin/reset-db.sql
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='bupos_test' AND pid<>pg_backend_pid();
DROP DATABASE IF EXISTS bupos_test;
CREATE DATABASE bupos_test;
