FROM postgres:15

# Environment variables will be set in docker-compose.yml
# POSTGRES_USER=postgres
# POSTGRES_PASSWORD=postgres
# POSTGRES_DB=youtube_rag

# Copy initialization scripts
COPY init.sql /docker-entrypoint-initdb.d/

# Custom PostgreSQL configuration (optional)
# COPY postgresql.conf /etc/postgresql/postgresql.conf

# Expose the PostgreSQL port
EXPOSE 5432

# The base postgres image already includes a CMD to start PostgreSQL