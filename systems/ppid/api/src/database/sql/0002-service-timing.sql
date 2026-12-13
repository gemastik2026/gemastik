ALTER TABLE ppid.permohonan_informasi
    DROP CONSTRAINT ck_permohonan_status;

ALTER TABLE ppid.permohonan_informasi
    ADD CONSTRAINT ck_permohonan_status
        CHECK (status IN ('pending', 'in_progress', 'approved', 'rejected'));

ALTER TABLE ppid.permohonan_informasi
    ADD COLUMN first_responded_at timestamptz,
    ADD COLUMN first_responded_by_user_id integer;

ALTER TABLE ppid.permohonan_informasi
    ADD CONSTRAINT fk_permohonan_first_responded_by_user
        FOREIGN KEY (first_responded_by_user_id) REFERENCES ppid.users (id) ON DELETE SET NULL,
    ADD CONSTRAINT ck_permohonan_timing CHECK (
        (first_responded_at IS NULL OR first_responded_at >= created_at)
        AND (processed_at IS NULL OR processed_at >= created_at)
        AND (
            first_responded_at IS NULL
            OR processed_at IS NULL
            OR processed_at >= first_responded_at
        )
    );

CREATE INDEX ix_permohonan_informasi_first_responded_by_user_id
    ON ppid.permohonan_informasi (first_responded_by_user_id);

CREATE INDEX ix_permohonan_performance_first_responded
    ON ppid.permohonan_informasi (first_responded_at)
    WHERE first_responded_at IS NOT NULL;

CREATE INDEX ix_permohonan_performance_processed
    ON ppid.permohonan_informasi (processed_at)
    WHERE processed_at IS NOT NULL;

ALTER TABLE ppid.keberatan_informasi
    DROP CONSTRAINT ck_keberatan_status;

ALTER TABLE ppid.keberatan_informasi
    ADD CONSTRAINT ck_keberatan_status
        CHECK (status IN ('pending', 'in_progress', 'responded'));

ALTER TABLE ppid.keberatan_informasi
    ADD COLUMN first_responded_at timestamptz,
    ADD COLUMN first_responded_by_user_id integer;

ALTER TABLE ppid.keberatan_informasi
    ADD CONSTRAINT fk_keberatan_first_responded_by_user
        FOREIGN KEY (first_responded_by_user_id) REFERENCES ppid.users (id) ON DELETE SET NULL,
    ADD CONSTRAINT ck_keberatan_timing CHECK (
        (first_responded_at IS NULL OR first_responded_at >= created_at)
        AND (processed_at IS NULL OR processed_at >= created_at)
        AND (
            first_responded_at IS NULL
            OR processed_at IS NULL
            OR processed_at >= first_responded_at
        )
    );

CREATE INDEX ix_keberatan_informasi_first_responded_by_user_id
    ON ppid.keberatan_informasi (first_responded_by_user_id);

CREATE INDEX ix_keberatan_performance_first_responded
    ON ppid.keberatan_informasi (first_responded_at)
    WHERE first_responded_at IS NOT NULL;

CREATE INDEX ix_keberatan_performance_processed
    ON ppid.keberatan_informasi (processed_at)
    WHERE processed_at IS NOT NULL;
