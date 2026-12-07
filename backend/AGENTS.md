## Database migrations

- Store SQL migrations in `../migrations/sql/`.
- Use Flyway versioned migration names: `V<number>__<description>.sql`.
- the api isn't running on port 5000, its a reverse proxy that combines the api and the frontend. The api has the prefix "/api"