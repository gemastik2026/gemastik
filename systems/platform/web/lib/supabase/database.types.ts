export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      agent_attachment_actions: {
        Row: {
          action: string
          attachment_id: string
          created_at: string
          id: string
          idempotency_key: string
          request_hash: string
          result_state: string | null
        }
        Insert: {
          action: string
          attachment_id: string
          created_at?: string
          id?: string
          idempotency_key: string
          request_hash: string
          result_state?: string | null
        }
        Update: {
          action?: string
          attachment_id?: string
          created_at?: string
          id?: string
          idempotency_key?: string
          request_hash?: string
          result_state?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachment_actions_attachment_id_fkey"
            columns: ["attachment_id"]
            isOneToOne: false
            referencedRelation: "agent_attachments"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_attachment_artifacts: {
        Row: {
          artifact_authentication_tag: string | null
          artifact_iv: string | null
          attachment_id: string
          created_at: string
          encrypted_artifact_ref: string | null
          expires_at: string
          id: string
          location_summary: string
          parse_job_key: string | null
          parser_version: string | null
          processing_state: string
          retrieval_namespace: string | null
          safe_failure_code: string | null
        }
        Insert: {
          artifact_authentication_tag?: string | null
          artifact_iv?: string | null
          attachment_id: string
          created_at?: string
          encrypted_artifact_ref?: string | null
          expires_at: string
          id?: string
          location_summary?: string
          parse_job_key?: string | null
          parser_version?: string | null
          processing_state?: string
          retrieval_namespace?: string | null
          safe_failure_code?: string | null
        }
        Update: {
          artifact_authentication_tag?: string | null
          artifact_iv?: string | null
          attachment_id?: string
          created_at?: string
          encrypted_artifact_ref?: string | null
          expires_at?: string
          id?: string
          location_summary?: string
          parse_job_key?: string | null
          parser_version?: string | null
          processing_state?: string
          retrieval_namespace?: string | null
          safe_failure_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachment_artifacts_attachment_id_fkey"
            columns: ["attachment_id"]
            isOneToOne: false
            referencedRelation: "agent_attachments"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_attachment_deliveries: {
        Row: {
          attachment_id: string
          created_at: string
          expires_at: string
          id: string
          idempotency_key: string
          opaque_external_reference: string | null
          operation: string
          published_version_id: string
          safe_failure_code: string | null
          status: string
          transfer_mode: string
        }
        Insert: {
          attachment_id: string
          created_at?: string
          expires_at: string
          id?: string
          idempotency_key: string
          opaque_external_reference?: string | null
          operation: string
          published_version_id: string
          safe_failure_code?: string | null
          status?: string
          transfer_mode: string
        }
        Update: {
          attachment_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          idempotency_key?: string
          opaque_external_reference?: string | null
          operation?: string
          published_version_id?: string
          safe_failure_code?: string | null
          status?: string
          transfer_mode?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachment_deliveries_attachment_id_fkey"
            columns: ["attachment_id"]
            isOneToOne: false
            referencedRelation: "agent_attachments"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_attachment_jobs: {
        Row: {
          attachment_id: string
          attempt: number
          created_at: string
          id: string
          idempotency_key: string
          job_kind: string
          lease_expires_at: string | null
          lease_owner: string | null
          safe_failure_code: string | null
          status: string
        }
        Insert: {
          attachment_id: string
          attempt?: number
          created_at?: string
          id?: string
          idempotency_key: string
          job_kind: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          safe_failure_code?: string | null
          status?: string
        }
        Update: {
          attachment_id?: string
          attempt?: number
          created_at?: string
          id?: string
          idempotency_key?: string
          job_kind?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          safe_failure_code?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachment_jobs_attachment_id_fkey"
            columns: ["attachment_id"]
            isOneToOne: false
            referencedRelation: "agent_attachments"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_attachment_links: {
        Row: {
          attachment_id: string
          conversation_id: string
          created_at: string
          delivery_id: string | null
          field_key: string
          id: string
          invalidated_at: string | null
          locked_at: string | null
          locked_checksum: string | null
          message_id: string | null
          operation: string
          review_version: number
        }
        Insert: {
          attachment_id: string
          conversation_id: string
          created_at?: string
          delivery_id?: string | null
          field_key: string
          id?: string
          invalidated_at?: string | null
          locked_at?: string | null
          locked_checksum?: string | null
          message_id?: string | null
          operation: string
          review_version?: number
        }
        Update: {
          attachment_id?: string
          conversation_id?: string
          created_at?: string
          delivery_id?: string | null
          field_key?: string
          id?: string
          invalidated_at?: string | null
          locked_at?: string | null
          locked_checksum?: string | null
          message_id?: string | null
          operation?: string
          review_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachment_links_attachment_id_fkey"
            columns: ["attachment_id"]
            isOneToOne: false
            referencedRelation: "agent_attachments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_attachment_links_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_attachment_links_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "agent_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_attachments: {
        Row: {
          byte_size: number
          checksum: string
          conversation_id: string
          created_at: string
          declared_mime: string
          detected_mime: string | null
          display_name: string
          expires_at: string
          id: string
          object_authentication_tag: string
          object_iv: string
          object_ref: string
          safe_failure_code: string | null
          state: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at: string
        }
        Insert: {
          byte_size: number
          checksum: string
          conversation_id: string
          created_at?: string
          declared_mime: string
          detected_mime?: string | null
          display_name: string
          expires_at: string
          id?: string
          object_authentication_tag: string
          object_iv: string
          object_ref: string
          safe_failure_code?: string | null
          state?: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at?: string
        }
        Update: {
          byte_size?: number
          checksum?: string
          conversation_id?: string
          created_at?: string
          declared_mime?: string
          detected_mime?: string | null
          display_name?: string
          expires_at?: string
          id?: string
          object_authentication_tag?: string
          object_iv?: string
          object_ref?: string
          safe_failure_code?: string | null
          state?: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachments_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_conversations: {
        Row: {
          agent_id: string
          agent_version_id: string | null
          binding_hash: string
          created_at: string
          expires_at: string
          id: string
          institution_id: string | null
          public_state: string
          session_status: string
          updated_at: string
          version: number
        }
        Insert: {
          agent_id: string
          agent_version_id?: string | null
          binding_hash: string
          created_at?: string
          expires_at: string
          id?: string
          institution_id?: string | null
          public_state: string
          session_status?: string
          updated_at?: string
          version?: number
        }
        Update: {
          agent_id?: string
          agent_version_id?: string | null
          binding_hash?: string
          created_at?: string
          expires_at?: string
          id?: string
          institution_id?: string | null
          public_state?: string
          session_status?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_conversations_agent_version_id_institution_id_fkey"
            columns: ["agent_version_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_versions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "agent_conversations_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_conversations_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_events: {
        Row: {
          conversation_id: string
          correlation_id: string
          created_at: string
          event_type: string
          expires_at: string
          id: number
          metadata: Json
          outcome: string
          public_state: string
        }
        Insert: {
          conversation_id: string
          correlation_id: string
          created_at?: string
          event_type: string
          expires_at: string
          id?: never
          metadata?: Json
          outcome: string
          public_state: string
        }
        Update: {
          conversation_id?: string
          correlation_id?: string
          created_at?: string
          event_type?: string
          expires_at?: string
          id?: never
          metadata?: Json
          outcome?: string
          public_state?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_events_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_messages: {
        Row: {
          citations: Json
          content: string
          conversation_id: string
          created_at: string
          id: string
          ordinal: number
          role: Database["public"]["Enums"]["agent_message_role"]
          status: Database["public"]["Enums"]["agent_message_status"]
        }
        Insert: {
          citations?: Json
          content: string
          conversation_id: string
          created_at?: string
          id?: string
          ordinal: number
          role: Database["public"]["Enums"]["agent_message_role"]
          status: Database["public"]["Enums"]["agent_message_status"]
        }
        Update: {
          citations?: Json
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          ordinal?: number
          role?: Database["public"]["Enums"]["agent_message_role"]
          status?: Database["public"]["Enums"]["agent_message_status"]
        }
        Relationships: [
          {
            foreignKeyName: "agent_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_rate_limits: {
        Row: {
          bucket_key: string
          request_count: number
          window_started_at: string
        }
        Insert: {
          bucket_key: string
          request_count: number
          window_started_at: string
        }
        Update: {
          bucket_key?: string
          request_count?: number
          window_started_at?: string
        }
        Relationships: []
      }
      agent_test_scenarios: {
        Row: {
          agent_id: string
          assertions: Json
          created_at: string
          id: string
          input: string
          institution_id: string
          is_required: boolean
          last_run_id: string | null
          name: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          agent_id: string
          assertions: Json
          created_at?: string
          id?: string
          input: string
          institution_id: string
          is_required?: boolean
          last_run_id?: string | null
          name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          agent_id?: string
          assertions?: Json
          created_at?: string
          id?: string
          input?: string
          institution_id?: string
          is_required?: boolean
          last_run_id?: string | null
          name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_test_scenarios_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_test_scenarios_last_run_fk"
            columns: ["last_run_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "sandbox_runs"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      agent_turns: {
        Row: {
          conversation_id: string
          created_at: string
          expected_version: number
          final_state: string | null
          final_version: number | null
          id: string
          idempotency_key: string
          message_id: string | null
          request_hash: string
          safe_error_code: string | null
          status: Database["public"]["Enums"]["agent_turn_status"]
          updated_at: string
        }
        Insert: {
          conversation_id: string
          created_at?: string
          expected_version: number
          final_state?: string | null
          final_version?: number | null
          id?: string
          idempotency_key: string
          message_id?: string | null
          request_hash: string
          safe_error_code?: string | null
          status: Database["public"]["Enums"]["agent_turn_status"]
          updated_at?: string
        }
        Update: {
          conversation_id?: string
          created_at?: string
          expected_version?: number
          final_state?: string | null
          final_version?: number | null
          id?: string
          idempotency_key?: string
          message_id?: string | null
          request_hash?: string
          safe_error_code?: string | null
          status?: Database["public"]["Enums"]["agent_turn_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_turns_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_turns_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "agent_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_versions: {
        Row: {
          agent_id: string
          id: string
          institution_id: string
          published_at: string
          published_by: string
          snapshot: Json
          version_number: number
        }
        Insert: {
          agent_id: string
          id?: string
          institution_id: string
          published_at?: string
          published_by: string
          snapshot: Json
          version_number: number
        }
        Update: {
          agent_id?: string
          id?: string
          institution_id?: string
          published_at?: string
          published_by?: string
          snapshot?: Json
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_versions_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_versions_published_by_fkey"
            columns: ["published_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_workflow_snapshots: {
        Row: {
          conversation_id: string
          conversation_version: number
          created_at: string
          gate_state: Json
          run_state: string | null
          schema_version: number
          updated_at: string
        }
        Insert: {
          conversation_id: string
          conversation_version: number
          created_at?: string
          gate_state: Json
          run_state?: string | null
          schema_version: number
          updated_at?: string
        }
        Update: {
          conversation_id?: string
          conversation_version?: number
          created_at?: string
          gate_state?: Json
          run_state?: string | null
          schema_version?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_workflow_snapshots_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: true
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      agents: {
        Row: {
          created_at: string
          created_by: string | null
          description: string
          fallback_message: string
          id: string
          institution_id: string | null
          instructions: string
          lock_version: number
          name: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string
          fallback_message?: string
          id?: string
          institution_id?: string | null
          instructions?: string
          lock_version?: number
          name: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string
          fallback_message?: string
          id?: string
          institution_id?: string | null
          instructions?: string
          lock_version?: number
          name?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "agents_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agents_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agents_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_events: {
        Row: {
          action: string
          actor_id: string
          created_at: string
          id: number
          institution_id: string | null
          metadata: Json
          object_id: string
          object_type: string
          result: string
        }
        Insert: {
          action: string
          actor_id: string
          created_at?: string
          id?: never
          institution_id?: string | null
          metadata?: Json
          object_id: string
          object_type: string
          result: string
        }
        Update: {
          action?: string
          actor_id?: string
          created_at?: string
          id?: never
          institution_id?: string | null
          metadata?: Json
          object_id?: string
          object_type?: string
          result?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_events_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
        ]
      }
      institution_members: {
        Row: {
          created_at: string
          id: string
          institution_id: string
          role: string
          status: Database["public"]["Enums"]["membership_status"]
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          institution_id: string
          role?: string
          status?: Database["public"]["Enums"]["membership_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          institution_id?: string
          role?: string
          status?: Database["public"]["Enums"]["membership_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "institution_members_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "institution_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      institutions: {
        Row: {
          created_at: string
          created_by: string
          deactivated_at: string | null
          id: string
          logo_path: string | null
          name: string
          slug: string
          status: Database["public"]["Enums"]["institution_status"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          deactivated_at?: string | null
          id?: string
          logo_path?: string | null
          name: string
          slug: string
          status?: Database["public"]["Enums"]["institution_status"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          deactivated_at?: string | null
          id?: string
          logo_path?: string | null
          name?: string
          slug?: string
          status?: Database["public"]["Enums"]["institution_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "institutions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          delivery_status: Database["public"]["Enums"]["invitation_delivery_status"]
          email: string
          expires_at: string
          id: string
          institution_id: string
          invited_by: string
          status: Database["public"]["Enums"]["invitation_status"]
          updated_at: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          delivery_status?: Database["public"]["Enums"]["invitation_delivery_status"]
          email: string
          expires_at: string
          id?: string
          institution_id: string
          invited_by: string
          status?: Database["public"]["Enums"]["invitation_status"]
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          delivery_status?: Database["public"]["Enums"]["invitation_delivery_status"]
          email?: string
          expires_at?: string
          id?: string
          institution_id?: string
          invited_by?: string
          status?: Database["public"]["Enums"]["invitation_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_chunks: {
        Row: {
          checksum: string
          chunk_index: number
          content: string
          created_at: string
          embedding: string
          id: string
          knowledge_space_id: string
          location: Json
          revision_id: string
          source_id: string
        }
        Insert: {
          checksum: string
          chunk_index: number
          content: string
          created_at?: string
          embedding: string
          id?: string
          knowledge_space_id: string
          location?: Json
          revision_id: string
          source_id: string
        }
        Update: {
          checksum?: string
          chunk_index?: number
          content?: string
          created_at?: string
          embedding?: string
          id?: string
          knowledge_space_id?: string
          location?: Json
          revision_id?: string
          source_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_chunks_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_chunks_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_chunks_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_cutover_state: {
        Row: {
          checkpoint: string
          created_at: string
          id: string
          mode: string
          updated_at: string
        }
        Insert: {
          checkpoint: string
          created_at?: string
          id: string
          mode: string
          updated_at?: string
        }
        Update: {
          checkpoint?: string
          created_at?: string
          id?: string
          mode?: string
          updated_at?: string
        }
        Relationships: []
      }
      knowledge_indexed_documents: {
        Row: {
          artifact_bucket: string
          artifact_checksum: string
          artifact_media_type: string
          artifact_storage_key: string
          content_checksum: string
          created_at: string
          document_key: string
          id: string
          knowledge_space_id: string
          pipeline_hash: string
          revision_id: string
          source_id: string
          workspace_key: string
        }
        Insert: {
          artifact_bucket: string
          artifact_checksum: string
          artifact_media_type: string
          artifact_storage_key: string
          content_checksum: string
          created_at?: string
          document_key: string
          id?: string
          knowledge_space_id: string
          pipeline_hash: string
          revision_id: string
          source_id: string
          workspace_key: string
        }
        Update: {
          artifact_bucket?: string
          artifact_checksum?: string
          artifact_media_type?: string
          artifact_storage_key?: string
          content_checksum?: string
          created_at?: string
          document_key?: string
          id?: string
          knowledge_space_id?: string
          pipeline_hash?: string
          revision_id?: string
          source_id?: string
          workspace_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_indexed_documents_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_indexed_documents_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: true
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_indexed_documents_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_jobs: {
        Row: {
          attempt: number
          available_at: string
          completed_at: string | null
          created_at: string
          draft_id: string | null
          error: Json | null
          id: string
          idempotency_key: string
          knowledge_space_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          mapping_id: string | null
          max_attempts: number | null
          operation: Database["public"]["Enums"]["knowledge_job_operation"]
          progress: number
          revision_id: string | null
          source_id: string
          started_at: string | null
          status: Database["public"]["Enums"]["job_status"]
          superseded_at: string | null
        }
        Insert: {
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          draft_id?: string | null
          error?: Json | null
          id?: string
          idempotency_key?: string
          knowledge_space_id: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          mapping_id?: string | null
          max_attempts?: number | null
          operation?: Database["public"]["Enums"]["knowledge_job_operation"]
          progress?: number
          revision_id?: string | null
          source_id: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          superseded_at?: string | null
        }
        Update: {
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          draft_id?: string | null
          error?: Json | null
          id?: string
          idempotency_key?: string
          knowledge_space_id?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          mapping_id?: string | null
          max_attempts?: number | null
          operation?: Database["public"]["Enums"]["knowledge_job_operation"]
          progress?: number
          revision_id?: string | null
          source_id?: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["job_status"]
          superseded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_jobs_draft_fkey"
            columns: ["draft_id"]
            isOneToOne: false
            referencedRelation: "knowledge_parse_drafts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_jobs_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_jobs_mapping_fkey"
            columns: ["mapping_id"]
            isOneToOne: false
            referencedRelation: "lightrag_document_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_jobs_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_jobs_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_parse_drafts: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          batch_id: string | null
          created_at: string
          derivative_path: string | null
          edited_markdown_path: string | null
          error_code: string | null
          error_message: string | null
          final_markdown_checksum: string | null
          final_markdown_path: string | null
          id: string
          knowledge_space_id: string
          original_checksum: string
          parse_metadata: Json
          parse_statistics: Json
          parser_markdown_path: string | null
          parser_version: string | null
          pipeline_version: string | null
          review_status: Database["public"]["Enums"]["knowledge_review_status"]
          revision_id: string | null
          source_id: string
          updated_at: string
          version: number
          warnings: Json
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          batch_id?: string | null
          created_at?: string
          derivative_path?: string | null
          edited_markdown_path?: string | null
          error_code?: string | null
          error_message?: string | null
          final_markdown_checksum?: string | null
          final_markdown_path?: string | null
          id?: string
          knowledge_space_id: string
          original_checksum: string
          parse_metadata?: Json
          parse_statistics?: Json
          parser_markdown_path?: string | null
          parser_version?: string | null
          pipeline_version?: string | null
          review_status?: Database["public"]["Enums"]["knowledge_review_status"]
          revision_id?: string | null
          source_id: string
          updated_at?: string
          version?: number
          warnings?: Json
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          batch_id?: string | null
          created_at?: string
          derivative_path?: string | null
          edited_markdown_path?: string | null
          error_code?: string | null
          error_message?: string | null
          final_markdown_checksum?: string | null
          final_markdown_path?: string | null
          id?: string
          knowledge_space_id?: string
          original_checksum?: string
          parse_metadata?: Json
          parse_statistics?: Json
          parser_markdown_path?: string | null
          parser_version?: string | null
          pipeline_version?: string | null
          review_status?: Database["public"]["Enums"]["knowledge_review_status"]
          revision_id?: string | null
          source_id?: string
          updated_at?: string
          version?: number
          warnings?: Json
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_parse_drafts_batch_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "knowledge_upload_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_parse_drafts_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_parse_drafts_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: true
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_parse_drafts_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_publication_jobs: {
        Row: {
          action: Database["public"]["Enums"]["knowledge_publication_action"]
          attempt: number
          available_at: string
          completed_at: string | null
          created_at: string
          failure_code: string | null
          failure_summary: string | null
          id: string
          idempotency_key: string
          knowledge_space_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          remote_mutation_started_at: string | null
          request_checksum: string
          revision_id: string
          source_id: string
          status: Database["public"]["Enums"]["knowledge_publication_job_state"]
        }
        Insert: {
          action: Database["public"]["Enums"]["knowledge_publication_action"]
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          failure_code?: string | null
          failure_summary?: string | null
          id?: string
          idempotency_key: string
          knowledge_space_id: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          remote_mutation_started_at?: string | null
          request_checksum: string
          revision_id: string
          source_id: string
          status?: Database["public"]["Enums"]["knowledge_publication_job_state"]
        }
        Update: {
          action?: Database["public"]["Enums"]["knowledge_publication_action"]
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          failure_code?: string | null
          failure_summary?: string | null
          id?: string
          idempotency_key?: string
          knowledge_space_id?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          remote_mutation_started_at?: string | null
          request_checksum?: string
          revision_id?: string
          source_id?: string
          status?: Database["public"]["Enums"]["knowledge_publication_job_state"]
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_publication_jobs_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_publication_jobs_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_publication_jobs_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_source_revisions: {
        Row: {
          activated_at: string | null
          chunk_count: number
          content_checksum: string | null
          content_storage_bucket: string | null
          content_storage_path: string | null
          created_at: string
          created_by: string | null
          error: Json | null
          id: string
          knowledge_space_id: string
          revision_number: number
          serving_state: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id: string
          status: Database["public"]["Enums"]["processing_status"]
          superseded_at: string | null
          title_snapshot: string | null
        }
        Insert: {
          activated_at?: string | null
          chunk_count?: number
          content_checksum?: string | null
          content_storage_bucket?: string | null
          content_storage_path?: string | null
          created_at?: string
          created_by?: string | null
          error?: Json | null
          id?: string
          knowledge_space_id: string
          revision_number: number
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id: string
          status?: Database["public"]["Enums"]["processing_status"]
          superseded_at?: string | null
          title_snapshot?: string | null
        }
        Update: {
          activated_at?: string | null
          chunk_count?: number
          content_checksum?: string | null
          content_storage_bucket?: string | null
          content_storage_path?: string | null
          created_at?: string
          created_by?: string | null
          error?: Json | null
          id?: string
          knowledge_space_id?: string
          revision_number?: number
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id?: string
          status?: Database["public"]["Enums"]["processing_status"]
          superseded_at?: string | null
          title_snapshot?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_source_revisions_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_source_revisions_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_sources: {
        Row: {
          active_revision_id: string | null
          byte_size: number | null
          content_text: string | null
          created_at: string
          created_by: string
          edit_version: number
          id: string
          indexed_revision_id: string | null
          is_active: boolean
          kind: Database["public"]["Enums"]["source_kind"]
          knowledge_space_id: string
          last_error: Json | null
          latest_revision_id: string | null
          mime_type: string | null
          publication_action:
            | Database["public"]["Enums"]["knowledge_publication_action"]
            | null
          publication_failure_code: string | null
          serving_state: Database["public"]["Enums"]["knowledge_serving_state"]
          source_url: string | null
          status: Database["public"]["Enums"]["processing_status"]
          storage_path: string | null
          title: string
          updated_at: string
        }
        Insert: {
          active_revision_id?: string | null
          byte_size?: number | null
          content_text?: string | null
          created_at?: string
          created_by: string
          edit_version?: number
          id?: string
          indexed_revision_id?: string | null
          is_active?: boolean
          kind: Database["public"]["Enums"]["source_kind"]
          knowledge_space_id: string
          last_error?: Json | null
          latest_revision_id?: string | null
          mime_type?: string | null
          publication_action?:
            | Database["public"]["Enums"]["knowledge_publication_action"]
            | null
          publication_failure_code?: string | null
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_url?: string | null
          status?: Database["public"]["Enums"]["processing_status"]
          storage_path?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          active_revision_id?: string | null
          byte_size?: number | null
          content_text?: string | null
          created_at?: string
          created_by?: string
          edit_version?: number
          id?: string
          indexed_revision_id?: string | null
          is_active?: boolean
          kind?: Database["public"]["Enums"]["source_kind"]
          knowledge_space_id?: string
          last_error?: Json | null
          latest_revision_id?: string | null
          mime_type?: string | null
          publication_action?:
            | Database["public"]["Enums"]["knowledge_publication_action"]
            | null
          publication_failure_code?: string | null
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_url?: string | null
          status?: Database["public"]["Enums"]["processing_status"]
          storage_path?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_sources_active_revision_fkey"
            columns: ["active_revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_sources_active_revision_source_fkey"
            columns: ["active_revision_id", "id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "source_id"]
          },
          {
            foreignKeyName: "knowledge_sources_indexed_revision_fkey"
            columns: ["indexed_revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_sources_indexed_revision_source_fkey"
            columns: ["indexed_revision_id", "id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "source_id"]
          },
          {
            foreignKeyName: "knowledge_sources_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_sources_latest_revision_fkey"
            columns: ["latest_revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_sources_latest_revision_source_fkey"
            columns: ["latest_revision_id", "id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "source_id"]
          },
        ]
      }
      knowledge_spaces: {
        Row: {
          created_at: string
          id: string
        }
        Insert: {
          created_at?: string
          id: string
        }
        Update: {
          created_at?: string
          id?: string
        }
        Relationships: []
      }
      knowledge_upload_batches: {
        Row: {
          aggregate_status: Database["public"]["Enums"]["knowledge_batch_status"]
          created_at: string
          created_by: string
          file_count: number
          id: string
          knowledge_space_id: string
          total_bytes: number
          updated_at: string
        }
        Insert: {
          aggregate_status?: Database["public"]["Enums"]["knowledge_batch_status"]
          created_at?: string
          created_by: string
          file_count: number
          id?: string
          knowledge_space_id: string
          total_bytes: number
          updated_at?: string
        }
        Update: {
          aggregate_status?: Database["public"]["Enums"]["knowledge_batch_status"]
          created_at?: string
          created_by?: string
          file_count?: number
          id?: string
          knowledge_space_id?: string
          total_bytes?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_upload_batches_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      lightrag_document_mappings: {
        Row: {
          adapter_status: Json
          agent_id: string
          content_checksum: string
          created_at: string
          deleted_at: string | null
          document_key: string
          id: string
          knowledge_space_id: string
          last_error: Json | null
          pipeline_hash: string
          revision_id: string
          serving_at: string | null
          source_id: string
          state: Database["public"]["Enums"]["lightrag_document_state"]
          updated_at: string
          workspace_key: string
        }
        Insert: {
          adapter_status?: Json
          agent_id: string
          content_checksum: string
          created_at?: string
          deleted_at?: string | null
          document_key: string
          id?: string
          knowledge_space_id: string
          last_error?: Json | null
          pipeline_hash: string
          revision_id: string
          serving_at?: string | null
          source_id: string
          state?: Database["public"]["Enums"]["lightrag_document_state"]
          updated_at?: string
          workspace_key: string
        }
        Update: {
          adapter_status?: Json
          agent_id?: string
          content_checksum?: string
          created_at?: string
          deleted_at?: string | null
          document_key?: string
          id?: string
          knowledge_space_id?: string
          last_error?: Json | null
          pipeline_hash?: string
          revision_id?: string
          serving_at?: string | null
          source_id?: string
          state?: Database["public"]["Enums"]["lightrag_document_state"]
          updated_at?: string
          workspace_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "lightrag_document_mappings_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lightrag_document_mappings_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lightrag_mappings_revision_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lightrag_mappings_source_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      lightrag_reindex_campaign_items: {
        Row: {
          attachment_id: string | null
          campaign_id: string
          content_checksum: string | null
          created_at: string
          failure_code: string | null
          id: string
          item_kind: string
          knowledge_space_id: string
          new_job_id: string | null
          new_pipeline_hash: string | null
          new_revision_id: string | null
          old_active_revision_id: string | null
          old_mapping_ids: string[] | null
          old_pipeline_hash: string | null
          scrape_revision_id: string | null
          source_ref: string
          status: string
          updated_at: string
        }
        Insert: {
          attachment_id?: string | null
          campaign_id: string
          content_checksum?: string | null
          created_at?: string
          failure_code?: string | null
          id?: string
          item_kind: string
          knowledge_space_id: string
          new_job_id?: string | null
          new_pipeline_hash?: string | null
          new_revision_id?: string | null
          old_active_revision_id?: string | null
          old_mapping_ids?: string[] | null
          old_pipeline_hash?: string | null
          scrape_revision_id?: string | null
          source_ref: string
          status?: string
          updated_at?: string
        }
        Update: {
          attachment_id?: string | null
          campaign_id?: string
          content_checksum?: string | null
          created_at?: string
          failure_code?: string | null
          id?: string
          item_kind?: string
          knowledge_space_id?: string
          new_job_id?: string | null
          new_pipeline_hash?: string | null
          new_revision_id?: string | null
          old_active_revision_id?: string | null
          old_mapping_ids?: string[] | null
          old_pipeline_hash?: string | null
          scrape_revision_id?: string | null
          source_ref?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lightrag_reindex_campaign_items_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lightrag_reindex_items_campaign_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "lightrag_reindex_campaigns"
            referencedColumns: ["id"]
          },
        ]
      }
      lightrag_reindex_campaigns: {
        Row: {
          created_at: string
          expected_attachment_count: number
          expected_candidate_count: number
          expected_knowledge_count: number
          failure_summary: Json | null
          id: string
          knowledge_space_id: string
          new_pipeline_hash: string
          old_pipeline_hash: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          expected_attachment_count?: number
          expected_candidate_count?: number
          expected_knowledge_count?: number
          failure_summary?: Json | null
          id?: string
          knowledge_space_id: string
          new_pipeline_hash: string
          old_pipeline_hash: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          expected_attachment_count?: number
          expected_candidate_count?: number
          expected_knowledge_count?: number
          failure_summary?: Json | null
          id?: string
          knowledge_space_id?: string
          new_pipeline_hash?: string
          old_pipeline_hash?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lightrag_reindex_campaigns_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_connections: {
        Row: {
          auth_type: Database["public"]["Enums"]["mcp_auth_type"]
          created_at: string
          created_by: string
          credential_iv: string | null
          credential_tag: string | null
          discovery_revision: number
          encrypted_credential: string | null
          endpoint: string
          health_metadata: Json
          id: string
          institution_id: string | null
          last_checked_at: string | null
          name: string
          owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          reference_adapter: boolean
          status: Database["public"]["Enums"]["connection_status"]
          updated_at: string
        }
        Insert: {
          auth_type?: Database["public"]["Enums"]["mcp_auth_type"]
          created_at?: string
          created_by: string
          credential_iv?: string | null
          credential_tag?: string | null
          discovery_revision?: number
          encrypted_credential?: string | null
          endpoint: string
          health_metadata?: Json
          id?: string
          institution_id?: string | null
          last_checked_at?: string | null
          name: string
          owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          reference_adapter?: boolean
          status?: Database["public"]["Enums"]["connection_status"]
          updated_at?: string
        }
        Update: {
          auth_type?: Database["public"]["Enums"]["mcp_auth_type"]
          created_at?: string
          created_by?: string
          credential_iv?: string | null
          credential_tag?: string | null
          discovery_revision?: number
          encrypted_credential?: string | null
          endpoint?: string
          health_metadata?: Json
          id?: string
          institution_id?: string | null
          last_checked_at?: string | null
          name?: string
          owner_scope?: Database["public"]["Enums"]["skill_owner_scope"]
          reference_adapter?: boolean
          status?: Database["public"]["Enums"]["connection_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_connections_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_connections_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_document_policy_mappings: {
        Row: {
          created_at: string
          document_policy: Json
          id: string
          institution_id: string
          operation: string
          tool_id: string
        }
        Insert: {
          created_at?: string
          document_policy: Json
          id?: string
          institution_id: string
          operation: string
          tool_id: string
        }
        Update: {
          created_at?: string
          document_policy?: Json
          id?: string
          institution_id?: string
          operation?: string
          tool_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_document_policy_mappings_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_document_policy_mappings_tool_id_fkey"
            columns: ["tool_id"]
            isOneToOne: false
            referencedRelation: "mcp_tools"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_mutation_idempotency: {
        Row: {
          created_at: string
          idempotency_key: string
          institution_id: string
          tool_id: string
        }
        Insert: {
          created_at?: string
          idempotency_key: string
          institution_id: string
          tool_id: string
        }
        Update: {
          created_at?: string
          idempotency_key?: string
          institution_id?: string
          tool_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_mutation_idempotency_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_mutation_idempotency_tool_id_fkey"
            columns: ["tool_id"]
            isOneToOne: false
            referencedRelation: "mcp_tools"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_tool_access_policies: {
        Row: {
          access_policy: Json
          created_at: string
          id: string
          institution_id: string
          tool_id: string
        }
        Insert: {
          access_policy: Json
          created_at?: string
          id?: string
          institution_id: string
          tool_id: string
        }
        Update: {
          access_policy?: Json
          created_at?: string
          id?: string
          institution_id?: string
          tool_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_tool_access_policies_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mcp_tool_access_policies_tool_id_fkey"
            columns: ["tool_id"]
            isOneToOne: false
            referencedRelation: "mcp_tools"
            referencedColumns: ["id"]
          },
        ]
      }
      mcp_tools: {
        Row: {
          capability_metadata: Json
          connection_id: string
          created_at: string
          description: string
          discovery_revision: number
          id: string
          input_schema: Json
          is_active: boolean
          name: string
          qualified_name: string
        }
        Insert: {
          capability_metadata?: Json
          connection_id: string
          created_at?: string
          description?: string
          discovery_revision: number
          id?: string
          input_schema: Json
          is_active?: boolean
          name: string
          qualified_name: string
        }
        Update: {
          capability_metadata?: Json
          connection_id?: string
          created_at?: string
          description?: string
          discovery_revision?: number
          id?: string
          input_schema?: Json
          is_active?: boolean
          name?: string
          qualified_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_tools_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "mcp_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          disabled_at: string | null
          display_name: string | null
          email: string
          global_role: Database["public"]["Enums"]["platform_role"] | null
          id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          disabled_at?: string | null
          display_name?: string | null
          email: string
          global_role?: Database["public"]["Enums"]["platform_role"] | null
          id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          disabled_at?: string | null
          display_name?: string | null
          email?: string
          global_role?: Database["public"]["Enums"]["platform_role"] | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      sandbox_runs: {
        Row: {
          agent_id: string
          assertions: Json
          citations: Json
          created_at: string
          created_by: string
          error: Json | null
          id: string
          input: string
          institution_id: string
          latency_ms: number | null
          pending_input_ciphertext: string | null
          pending_input_iv: string | null
          pending_input_tag: string | null
          pending_mutation: Json | null
          response: string | null
          retrieval_trace: Json
          scenario_id: string | null
          status: Database["public"]["Enums"]["run_status"]
          target: Database["public"]["Enums"]["run_target"]
          tool_trace: Json
          version_id: string | null
        }
        Insert: {
          agent_id: string
          assertions?: Json
          citations?: Json
          created_at?: string
          created_by: string
          error?: Json | null
          id?: string
          input: string
          institution_id: string
          latency_ms?: number | null
          pending_input_ciphertext?: string | null
          pending_input_iv?: string | null
          pending_input_tag?: string | null
          pending_mutation?: Json | null
          response?: string | null
          retrieval_trace?: Json
          scenario_id?: string | null
          status: Database["public"]["Enums"]["run_status"]
          target: Database["public"]["Enums"]["run_target"]
          tool_trace?: Json
          version_id?: string | null
        }
        Update: {
          agent_id?: string
          assertions?: Json
          citations?: Json
          created_at?: string
          created_by?: string
          error?: Json | null
          id?: string
          input?: string
          institution_id?: string
          latency_ms?: number | null
          pending_input_ciphertext?: string | null
          pending_input_iv?: string | null
          pending_input_tag?: string | null
          pending_mutation?: Json | null
          response?: string | null
          retrieval_trace?: Json
          scenario_id?: string | null
          status?: Database["public"]["Enums"]["run_status"]
          target?: Database["public"]["Enums"]["run_target"]
          tool_trace?: Json
          version_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sandbox_runs_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sandbox_runs_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sandbox_runs_scenario_id_institution_id_fkey"
            columns: ["scenario_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_test_scenarios"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "sandbox_runs_version_id_institution_id_fkey"
            columns: ["version_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_versions"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      skill_fields: {
        Row: {
          created_at: string
          field_key: string
          field_type: string
          id: string
          institution_id: string
          is_required: boolean
          label: string
          skill_id: string
          sort_order: number
          updated_at: string
          validation: Json
        }
        Insert: {
          created_at?: string
          field_key: string
          field_type: string
          id?: string
          institution_id: string
          is_required?: boolean
          label: string
          skill_id: string
          sort_order?: number
          updated_at?: string
          validation?: Json
        }
        Update: {
          created_at?: string
          field_key?: string
          field_type?: string
          id?: string
          institution_id?: string
          is_required?: boolean
          label?: string
          skill_id?: string
          sort_order?: number
          updated_at?: string
          validation?: Json
        }
        Relationships: [
          {
            foreignKeyName: "skill_fields_skill_id_institution_id_fkey"
            columns: ["skill_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      skill_package_cleanup_jobs: {
        Row: {
          actor_id: string
          attempt_count: number
          available_at: string
          completed_at: string | null
          created_at: string
          id: string
          institution_id: string | null
          last_error: string | null
          object_keys: Json
          reason: string
        }
        Insert: {
          actor_id: string
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          institution_id?: string | null
          last_error?: string | null
          object_keys?: Json
          reason: string
        }
        Update: {
          actor_id?: string
          attempt_count?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          id?: string
          institution_id?: string | null
          last_error?: string | null
          object_keys?: Json
          reason?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_cleanup_jobs_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_package_cleanup_jobs_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
        ]
      }
      skill_package_files: {
        Row: {
          byte_size: number
          checksum: string
          created_at: string
          id: string
          institution_id: string | null
          is_text: boolean
          mime_type: string
          path: string
          revision_id: string
          storage_key: string
        }
        Insert: {
          byte_size: number
          checksum: string
          created_at?: string
          id?: string
          institution_id?: string | null
          is_text?: boolean
          mime_type: string
          path: string
          revision_id: string
          storage_key: string
        }
        Update: {
          byte_size?: number
          checksum?: string
          created_at?: string
          id?: string
          institution_id?: string | null
          is_text?: boolean
          mime_type?: string
          path?: string
          revision_id?: string
          storage_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_files_revision_id_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "skill_package_revisions"
            referencedColumns: ["id"]
          },
        ]
      }
      skill_package_revisions: {
        Row: {
          created_at: string
          created_by: string
          entrypoint: string
          id: string
          institution_id: string | null
          model_name: string | null
          package_id: string
          root_checksum: string
          source: string
          spec_flavor: string | null
          validation_status: string
          warnings: Json
        }
        Insert: {
          created_at?: string
          created_by: string
          entrypoint: string
          id?: string
          institution_id?: string | null
          model_name?: string | null
          package_id: string
          root_checksum: string
          source: string
          spec_flavor?: string | null
          validation_status?: string
          warnings?: Json
        }
        Update: {
          created_at?: string
          created_by?: string
          entrypoint?: string
          id?: string
          institution_id?: string | null
          model_name?: string | null
          package_id?: string
          root_checksum?: string
          source?: string
          spec_flavor?: string | null
          validation_status?: string
          warnings?: Json
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_revisions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_package_revisions_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "skill_packages"
            referencedColumns: ["id"]
          },
        ]
      }
      skill_packages: {
        Row: {
          active_revision_id: string | null
          agent_id: string
          created_at: string
          created_by: string
          id: string
          institution_id: string | null
          skill_id: string
          updated_at: string
          updated_by: string
        }
        Insert: {
          active_revision_id?: string | null
          agent_id: string
          created_at?: string
          created_by: string
          id?: string
          institution_id?: string | null
          skill_id: string
          updated_at?: string
          updated_by: string
        }
        Update: {
          active_revision_id?: string | null
          agent_id?: string
          created_at?: string
          created_by?: string
          id?: string
          institution_id?: string | null
          skill_id?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_packages_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_packages_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_packages_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_packages_skill_id_fkey"
            columns: ["skill_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_packages_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      skills: {
        Row: {
          agent_id: string
          archived_at: string | null
          created_at: string
          description: string
          id: string
          institution_id: string | null
          instructions: string
          lock_version: number
          name: string
          owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          package_id: string | null
          package_revision_id: string
          package_root_checksum: string | null
          publication_status: Database["public"]["Enums"]["skill_publication_status"]
          sort_order: number
          system_role: string | null
          updated_at: string
        }
        Insert: {
          agent_id: string
          archived_at?: string | null
          created_at?: string
          description?: string
          id?: string
          institution_id?: string | null
          instructions?: string
          lock_version?: number
          name: string
          owner_scope?: Database["public"]["Enums"]["skill_owner_scope"]
          package_id?: string | null
          package_revision_id: string
          package_root_checksum?: string | null
          publication_status: Database["public"]["Enums"]["skill_publication_status"]
          sort_order?: number
          system_role?: string | null
          updated_at?: string
        }
        Update: {
          agent_id?: string
          archived_at?: string | null
          created_at?: string
          description?: string
          id?: string
          institution_id?: string | null
          instructions?: string
          lock_version?: number
          name?: string
          owner_scope?: Database["public"]["Enums"]["skill_owner_scope"]
          package_id?: string | null
          package_revision_id?: string
          package_root_checksum?: string | null
          publication_status?: Database["public"]["Enums"]["skill_publication_status"]
          sort_order?: number
          system_role?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "skills_global_agent_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skills_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "skill_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skills_package_revision_id_fkey"
            columns: ["package_revision_id"]
            isOneToOne: false
            referencedRelation: "skill_package_revisions"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_idempotency_keys: {
        Row: {
          actor_id: string
          checksum_purged_at: string | null
          created_at: string
          id: string
          idempotency_key: string
          knowledge_space_id: string
          operation: string
          request_checksum: string | null
          resource_id: string | null
        }
        Insert: {
          actor_id: string
          checksum_purged_at?: string | null
          created_at?: string
          id?: string
          idempotency_key: string
          knowledge_space_id: string
          operation: string
          request_checksum?: string | null
          resource_id?: string | null
        }
        Update: {
          actor_id?: string
          checksum_purged_at?: string | null
          created_at?: string
          id?: string
          idempotency_key?: string
          knowledge_space_id?: string
          operation?: string
          request_checksum?: string | null
          resource_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_idempotency_keys_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_item_revisions: {
        Row: {
          attempt: number
          attempt_id: string
          attributes: Json
          available_artifacts: string[]
          byte_size: number | null
          candidate_document_key: string | null
          candidate_workspace_key: string | null
          canonical_url: string
          created_at: string
          derivative_storage_key: string | null
          description: string | null
          expires_at: string | null
          failed_phase: string | null
          failure_code: string | null
          final_url: string | null
          firecrawl_metadata: Json
          id: string
          images: string[]
          index_lease_expires_at: string | null
          index_lease_owner: string | null
          item_id: string
          job_id: string
          knowledge_source_id: string | null
          knowledge_space_id: string
          links: string[]
          markdown_excerpt: string | null
          media_type: string | null
          metadata: Json
          normalized_checksum: string | null
          normalized_storage_key: string | null
          original_storage_key: string | null
          pipeline_hash: string | null
          promoted_revision_id: string | null
          raw_checksum: string | null
          result_kind: Database["public"]["Enums"]["web_scrape_result_kind"]
          retryable: boolean
          reviewed_at: string | null
          reviewed_by: string | null
          run_id: string
          state: Database["public"]["Enums"]["web_scrape_result_state"]
          title: string | null
          updated_at: string
        }
        Insert: {
          attempt?: number
          attempt_id: string
          attributes?: Json
          available_artifacts?: string[]
          byte_size?: number | null
          candidate_document_key?: string | null
          candidate_workspace_key?: string | null
          canonical_url: string
          created_at?: string
          derivative_storage_key?: string | null
          description?: string | null
          expires_at?: string | null
          failed_phase?: string | null
          failure_code?: string | null
          final_url?: string | null
          firecrawl_metadata?: Json
          id?: string
          images?: string[]
          index_lease_expires_at?: string | null
          index_lease_owner?: string | null
          item_id: string
          job_id: string
          knowledge_source_id?: string | null
          knowledge_space_id: string
          links?: string[]
          markdown_excerpt?: string | null
          media_type?: string | null
          metadata?: Json
          normalized_checksum?: string | null
          normalized_storage_key?: string | null
          original_storage_key?: string | null
          pipeline_hash?: string | null
          promoted_revision_id?: string | null
          raw_checksum?: string | null
          result_kind: Database["public"]["Enums"]["web_scrape_result_kind"]
          retryable?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          run_id: string
          state: Database["public"]["Enums"]["web_scrape_result_state"]
          title?: string | null
          updated_at?: string
        }
        Update: {
          attempt?: number
          attempt_id?: string
          attributes?: Json
          available_artifacts?: string[]
          byte_size?: number | null
          candidate_document_key?: string | null
          candidate_workspace_key?: string | null
          canonical_url?: string
          created_at?: string
          derivative_storage_key?: string | null
          description?: string | null
          expires_at?: string | null
          failed_phase?: string | null
          failure_code?: string | null
          final_url?: string | null
          firecrawl_metadata?: Json
          id?: string
          images?: string[]
          index_lease_expires_at?: string | null
          index_lease_owner?: string | null
          item_id?: string
          job_id?: string
          knowledge_source_id?: string | null
          knowledge_space_id?: string
          links?: string[]
          markdown_excerpt?: string | null
          media_type?: string | null
          metadata?: Json
          normalized_checksum?: string | null
          normalized_storage_key?: string | null
          original_storage_key?: string | null
          pipeline_hash?: string | null
          promoted_revision_id?: string | null
          raw_checksum?: string | null
          result_kind?: Database["public"]["Enums"]["web_scrape_result_kind"]
          retryable?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          run_id?: string
          state?: Database["public"]["Enums"]["web_scrape_result_state"]
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_item_revisions_attempt_fkey"
            columns: ["attempt_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_item_revisions_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_revisions_item_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_revisions_job_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_revisions_promoted_revision_fkey"
            columns: ["promoted_revision_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_revisions_run_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_revisions_source_fkey"
            columns: ["knowledge_source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_items: {
        Row: {
          active_scrape_revision_id: string | null
          canonical_url: string
          created_at: string
          first_seen_at: string
          id: string
          knowledge_source_id: string | null
          knowledge_space_id: string
          last_seen_at: string
          updated_at: string
        }
        Insert: {
          active_scrape_revision_id?: string | null
          canonical_url: string
          created_at?: string
          first_seen_at?: string
          id?: string
          knowledge_source_id?: string | null
          knowledge_space_id: string
          last_seen_at?: string
          updated_at?: string
        }
        Update: {
          active_scrape_revision_id?: string | null
          canonical_url?: string
          created_at?: string
          first_seen_at?: string
          id?: string
          knowledge_source_id?: string | null
          knowledge_space_id?: string
          last_seen_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_items_active_revision_fkey"
            columns: ["active_scrape_revision_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_item_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_items_knowledge_source_fkey"
            columns: ["knowledge_source_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_items_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_jobs: {
        Row: {
          attempt_count: number
          cancel_requested_at: string | null
          counts: Json
          created_at: string
          created_by: string
          deleted_at: string | null
          id: string
          knowledge_space_id: string
          last_error_code: string | null
          last_error_summary: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          options_purged_at: string | null
          request_options: Json | null
          reviewed_at: string | null
          reviewed_by: string | null
          source_url: string
          state: Database["public"]["Enums"]["web_scrape_job_state"]
          state_changed_at: string
          terminal_at: string | null
          updated_at: string
        }
        Insert: {
          attempt_count?: number
          cancel_requested_at?: string | null
          counts?: Json
          created_at?: string
          created_by: string
          deleted_at?: string | null
          id?: string
          knowledge_space_id: string
          last_error_code?: string | null
          last_error_summary?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          options_purged_at?: string | null
          request_options?: Json | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_url: string
          state?: Database["public"]["Enums"]["web_scrape_job_state"]
          state_changed_at?: string
          terminal_at?: string | null
          updated_at?: string
        }
        Update: {
          attempt_count?: number
          cancel_requested_at?: string | null
          counts?: Json
          created_at?: string
          created_by?: string
          deleted_at?: string | null
          id?: string
          knowledge_space_id?: string
          last_error_code?: string | null
          last_error_summary?: string | null
          lease_expires_at?: string | null
          lease_owner?: string | null
          operation?: Database["public"]["Enums"]["web_scrape_operation"]
          options_purged_at?: string | null
          request_options?: Json | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          source_url?: string
          state?: Database["public"]["Enums"]["web_scrape_job_state"]
          state_changed_at?: string
          terminal_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_jobs_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_map_selections: {
        Row: {
          created_at: string
          created_job_id: string
          id: string
          knowledge_space_id: string
          parent_result_id: string
          target_canonical_url: string
        }
        Insert: {
          created_at?: string
          created_job_id: string
          id?: string
          knowledge_space_id: string
          parent_result_id: string
          target_canonical_url: string
        }
        Update: {
          created_at?: string
          created_job_id?: string
          id?: string
          knowledge_space_id?: string
          parent_result_id?: string
          target_canonical_url?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_map_selections_job_fkey"
            columns: ["created_job_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_map_selections_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_map_selections_parent_fkey"
            columns: ["parent_result_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_item_revisions"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_result_artifacts: {
        Row: {
          byte_size: number
          checksum: string
          created_at: string
          format: string
          id: string
          knowledge_space_id: string
          media_type: string
          result_id: string
          storage_key: string
        }
        Insert: {
          byte_size: number
          checksum: string
          created_at?: string
          format: string
          id?: string
          knowledge_space_id: string
          media_type: string
          result_id: string
          storage_key: string
        }
        Update: {
          byte_size?: number
          checksum?: string
          created_at?: string
          format?: string
          id?: string
          knowledge_space_id?: string
          media_type?: string
          result_id?: string
          storage_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_artifacts_result_fkey"
            columns: ["result_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_item_revisions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_result_artifacts_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_runs: {
        Row: {
          attempt: number
          automatic_retry_count: number
          available_at: string
          cancel_requested_at: string | null
          completed_at: string | null
          counts: Json
          created_at: string
          failure_code: string | null
          failure_summary: string | null
          firecrawl_job_id: string | null
          heartbeat_at: string | null
          id: string
          job_id: string
          knowledge_space_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          max_automatic_retries: number
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          parent_run_id: string | null
          started_at: string | null
          state: Database["public"]["Enums"]["web_scrape_run_state"]
          trigger: Database["public"]["Enums"]["web_scrape_trigger"]
          trigger_actor_id: string | null
          updated_at: string
        }
        Insert: {
          attempt?: number
          automatic_retry_count?: number
          available_at?: string
          cancel_requested_at?: string | null
          completed_at?: string | null
          counts?: Json
          created_at?: string
          failure_code?: string | null
          failure_summary?: string | null
          firecrawl_job_id?: string | null
          heartbeat_at?: string | null
          id?: string
          job_id: string
          knowledge_space_id: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          max_automatic_retries?: number
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          parent_run_id?: string | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["web_scrape_run_state"]
          trigger: Database["public"]["Enums"]["web_scrape_trigger"]
          trigger_actor_id?: string | null
          updated_at?: string
        }
        Update: {
          attempt?: number
          automatic_retry_count?: number
          available_at?: string
          cancel_requested_at?: string | null
          completed_at?: string | null
          counts?: Json
          created_at?: string
          failure_code?: string | null
          failure_summary?: string | null
          firecrawl_job_id?: string | null
          heartbeat_at?: string | null
          id?: string
          job_id?: string
          knowledge_space_id?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          max_attempts?: number
          max_automatic_retries?: number
          operation?: Database["public"]["Enums"]["web_scrape_operation"]
          parent_run_id?: string | null
          started_at?: string | null
          state?: Database["public"]["Enums"]["web_scrape_run_state"]
          trigger?: Database["public"]["Enums"]["web_scrape_trigger"]
          trigger_actor_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_runs_job_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_runs_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "web_scrape_runs_parent_fkey"
            columns: ["parent_run_id"]
            isOneToOne: false
            referencedRelation: "web_scrape_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      web_scrape_workers: {
        Row: {
          knowledge_space_id: string
          last_heartbeat_at: string
          worker_id: string
        }
        Insert: {
          knowledge_space_id: string
          last_heartbeat_at?: string
          worker_id: string
        }
        Update: {
          knowledge_space_id?: string
          last_heartbeat_at?: string
          worker_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_scrape_workers_knowledge_space_fkey"
            columns: ["knowledge_space_id"]
            isOneToOne: false
            referencedRelation: "knowledge_spaces"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_invitation: { Args: { invitation_id: string }; Returns: string }
      accept_lightrag_reindex_campaign: {
        Args: { campaign_id: string }
        Returns: undefined
      }
      activate_lightrag_revision: {
        Args: {
          expected_mapping_ids: string[]
          job_id: string
          worker_id: string
        }
        Returns: boolean
      }
      approve_knowledge_draft: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_draft_id: string
          p_expected_version: number
          p_portal: string
        }
        Returns: {
          final_checksum: string
          job_id: string
          revision_id: string
        }[]
      }
      approve_knowledge_parse_draft: {
        Args: {
          p_actor_id: string
          p_bucket: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_draft_id: string
          p_expected_version: number
          p_path: string
          p_portal: string
          p_revision_id: string
          p_source_id: string
          p_title: string
        }
        Returns: {
          edit_version: number
          job_id: string
          revision_id: string
          status: string
        }[]
      }
      archive_skill:
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_skill_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_skill_id: string
            }
            Returns: Json
          }
      begin_agent_turn: {
        Args: {
          conversation_id: string
          expected_version: number
          idempotency_key: string
          request_hash: string
        }
        Returns: {
          actual_version: number
          kind: string
          turn_id: string
        }[]
      }
      claim_attachment_job: {
        Args: { lease_seconds?: number; worker_id: string }
        Returns: {
          attachment_id: string
          attempt: number
          created_at: string
          id: string
          idempotency_key: string
          job_kind: string
          lease_expires_at: string | null
          lease_owner: string | null
          safe_failure_code: string | null
          status: string
        }[]
        SetofOptions: {
          from: "*"
          to: "agent_attachment_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_knowledge_job: {
        Args: { lease_seconds?: number; worker_id: string }
        Returns: {
          attempt: number
          available_at: string
          completed_at: string | null
          created_at: string
          draft_id: string | null
          error: Json | null
          id: string
          idempotency_key: string
          knowledge_space_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          mapping_id: string | null
          max_attempts: number | null
          operation: Database["public"]["Enums"]["knowledge_job_operation"]
          progress: number
          revision_id: string | null
          source_id: string
          started_at: string | null
          status: Database["public"]["Enums"]["job_status"]
          superseded_at: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "knowledge_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_knowledge_publication_job: {
        Args: { lease_seconds: number; worker_id: string }
        Returns: {
          action: Database["public"]["Enums"]["knowledge_publication_action"]
          artifact_bucket: string
          artifact_checksum: string
          artifact_media_type: string
          artifact_storage_key: string
          attempt: number
          expected_mapping_ids: string[]
          id: string
          lease_owner: string
          max_attempts: number
          remote_mutation_started_at: string
          revision_id: string
          source_id: string
          status: Database["public"]["Enums"]["knowledge_publication_job_state"]
        }[]
      }
      claim_mcp_mutation_idempotency: {
        Args: {
          idempotency_key: string
          target_institution_id: string
          target_tool_id: string
        }
        Returns: boolean
      }
      claim_skill_package_cleanup_jobs: {
        Args: { p_max_jobs?: number }
        Returns: {
          actor_id: string
          id: string
          institution_id: string
          object_keys: Json
          reason: string
        }[]
      }
      claim_web_scrape_attempt: {
        Args: { lease_seconds: number; worker_id: string }
        Returns: {
          attempt: number
          automatic_retry_count: number
          available_at: string
          cancel_requested_at: string | null
          completed_at: string | null
          counts: Json
          created_at: string
          failure_code: string | null
          failure_summary: string | null
          firecrawl_job_id: string | null
          heartbeat_at: string | null
          id: string
          job_id: string
          knowledge_space_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          max_attempts: number
          max_automatic_retries: number
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          parent_run_id: string | null
          started_at: string | null
          state: Database["public"]["Enums"]["web_scrape_run_state"]
          trigger: Database["public"]["Enums"]["web_scrape_trigger"]
          trigger_actor_id: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "web_scrape_runs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_web_scrape_index_result: {
        Args: { lease_seconds: number; worker_id: string }
        Returns: {
          artifact_bucket: string
          artifact_media_type: string
          artifact_storage_key: string
          canonical_url: string
          job_id: string
          lease_expires_at: string
          lease_owner: string
          normalized_checksum: string
          result_id: string
        }[]
      }
      claim_web_scrape_options_purge: {
        Args: { lease_seconds: number; worker_id: string }
        Returns: {
          attempt_count: number
          cancel_requested_at: string | null
          counts: Json
          created_at: string
          created_by: string
          deleted_at: string | null
          id: string
          knowledge_space_id: string
          last_error_code: string | null
          last_error_summary: string | null
          lease_expires_at: string | null
          lease_owner: string | null
          operation: Database["public"]["Enums"]["web_scrape_operation"]
          options_purged_at: string | null
          request_options: Json | null
          reviewed_at: string | null
          reviewed_by: string | null
          source_url: string
          state: Database["public"]["Enums"]["web_scrape_job_state"]
          state_changed_at: string
          terminal_at: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "web_scrape_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cleanup_expired_skill_package_uploads: { Args: never; Returns: undefined }
      commit_agent_workflow_boundary: {
        Args: {
          p_conversation_id: string
          p_correlation_id: string
          p_event_metadata: Json
          p_event_outcome: string
          p_event_type: string
          p_expected_version: number
          p_gate_state: Json
          p_messages: Json
          p_run_state: string
          p_state: string
          p_turn_id: string
        }
        Returns: {
          message_ids: string[]
          new_version: number
        }[]
      }
      commit_skill_revision:
        | {
            Args: {
              p_actor_id: string
              p_agent_id: string
              p_description?: string
              p_expected_lock_version?: number
              p_file_manifest?: Json
              p_institution_id: string
              p_instructions?: string
              p_model_name?: string
              p_name?: string
              p_root_checksum?: string
              p_skill_id?: string
              p_source?: string
              p_spec_flavor?: string
              p_validation_status?: string
              p_warnings?: Json
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_agent_id: string
              p_description?: string
              p_expected_lock_version?: number
              p_file_manifest?: Json
              p_institution_id: string
              p_instructions?: string
              p_model_name?: string
              p_name?: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_root_checksum?: string
              p_skill_id?: string
              p_source?: string
              p_spec_flavor?: string
              p_validation_status?: string
              p_warnings?: Json
            }
            Returns: Json
          }
      complete_attachment_job: {
        Args: { job_id: string; worker_id: string }
        Returns: boolean
      }
      complete_knowledge_isolated_index: {
        Args: { job_id: string; worker_id: string }
        Returns: undefined
      }
      complete_knowledge_job: {
        Args: { job_id: string; worker_id: string }
        Returns: undefined
      }
      complete_knowledge_parse: {
        Args: {
          p_derivative_path: string
          p_draft_id: string
          p_job_id: string
          p_parse_metadata: Json
          p_parse_statistics: Json
          p_parser_markdown_path: string
          p_parser_version: string
          p_pipeline_version: string
          p_warnings: Json
        }
        Returns: undefined
      }
      complete_knowledge_publish: {
        Args: {
          expected_mapping_ids: string[]
          job_id: string
          worker_id: string
        }
        Returns: undefined
      }
      complete_knowledge_publish_rollback: {
        Args: {
          expected_mapping_ids: string[]
          failure: Json
          job_id: string
          worker_id: string
        }
        Returns: undefined
      }
      complete_knowledge_unpublish: {
        Args: {
          expected_mapping_ids: string[]
          job_id: string
          worker_id: string
        }
        Returns: undefined
      }
      complete_lightrag_document_delete: {
        Args: { job_id: string; mapping_id: string; worker_id: string }
        Returns: undefined
      }
      complete_lightrag_reindex_item: {
        Args: {
          campaign_id: string
          item_id: string
          observed_pipeline_hash: string
        }
        Returns: undefined
      }
      complete_web_scrape_result_index: {
        Args: {
          p_content_checksum: string
          p_document_key: string
          p_pipeline_hash: string
          p_workspace_key: string
          result_id: string
          worker_id: string
        }
        Returns: undefined
      }
      consume_agent_rate_limit: {
        Args: { bucket_key: string; maximum: number; window_seconds: number }
        Returns: boolean
      }
      create_knowledge_file_draft: {
        Args: {
          p_actor_id: string
          p_batch_id: string
          p_checksum: string
          p_created_by: string
          p_ctx_id: string
          p_ctx_slug: string
          p_kind?: string
          p_mime: string
          p_path: string
          p_portal: string
          p_size: number
          p_title: string
        }
        Returns: {
          draft_id: string
          job_id: string
          revision_id: string
          source_id: string
        }[]
      }
      create_knowledge_text_source_with_snapshot: {
        Args: {
          p_actor_id: string
          p_bucket: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_original_text: string
          p_path: string
          p_portal: string
          p_revision_id: string
          p_source_id: string
          p_title: string
        }
        Returns: {
          job_id: string
          revision_id: string
          source_id: string
        }[]
      }
      create_knowledge_upload_batch: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_file_count: number
          p_portal: string
          p_total_bytes: number
        }
        Returns: string
      }
      create_knowledge_url_source_with_snapshot: {
        Args: {
          p_actor_id: string
          p_bucket: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_path: string
          p_portal: string
          p_revision_id: string
          p_source_id: string
          p_source_url: string
          p_title: string
        }
        Returns: {
          job_id: string
          revision_id: string
          source_id: string
        }[]
      }
      create_mcp_connection: {
        Args: {
          p_actor_id: string
          p_auth_type?: Database["public"]["Enums"]["mcp_auth_type"]
          p_credential_iv?: string
          p_credential_tag?: string
          p_encrypted_credential?: string
          p_endpoint: string
          p_institution_id: string
          p_name: string
          p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          p_reference_adapter?: boolean
        }
        Returns: string
      }
      create_pending_invitation: {
        Args: {
          p_email: string
          p_expires_at: string
          p_institution_id: string
          p_invited_by: string
        }
        Returns: string
      }
      create_web_scrape_job: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_key: string
          p_payload: Json
          p_portal: string
        }
        Returns: string
      }
      create_web_scrape_jobs_from_map_selections: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_key: string
          p_parent_job_id: string
          p_portal: string
          p_targets: string[]
        }
        Returns: {
          job_id: string
          source_url: string
        }[]
      }
      deactivate_knowledge_source: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_portal: string
          p_source_id: string
        }
        Returns: undefined
      }
      delete_agent_conversation: {
        Args: { target_binding_hash: string; target_conversation_id: string }
        Returns: undefined
      }
      delete_mcp_connection: {
        Args: {
          p_actor_id: string
          p_connection_id: string
          p_institution_id: string
          p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
        }
        Returns: undefined
      }
      delete_web_scrape_job: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_job_id: string
          p_key: string
          p_portal: string
        }
        Returns: string
      }
      fail_attachment_job: {
        Args: { failure_code: string; job_id: string; worker_id: string }
        Returns: boolean
      }
      fail_knowledge_job: {
        Args: {
          failure: Json
          job_id: string
          retryable: boolean
          worker_id: string
        }
        Returns: undefined
      }
      fail_knowledge_publication: {
        Args: { failure: Json; job_id: string; worker_id: string }
        Returns: undefined
      }
      fail_lightrag_reindex_item: {
        Args: { campaign_id: string; failure_code: string; item_id: string }
        Returns: undefined
      }
      fail_web_scrape_job: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_job_id: string
          p_key: string
          p_portal: string
        }
        Returns: string
      }
      finalize_superseded_knowledge_job: {
        Args: { expected_mapping_ids: string[]; job_id: string }
        Returns: undefined
      }
      find_or_create_web_scrape_source: {
        Args: {
          p_actor_id: string
          p_candidate_revision_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_portal: string
        }
        Returns: string
      }
      hard_delete_skill:
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_skill_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_skill_id: string
            }
            Returns: Json
          }
      insert_skill_audit: {
        Args: {
          p_action: string
          p_actor_id: string
          p_institution_id: string
          p_metadata?: Json
          p_skill_id: string
        }
        Returns: undefined
      }
      is_knowledge_job_latest: {
        Args: { job_id: string; worker_id: string }
        Returns: boolean
      }
      lock_attachment_review: {
        Args: {
          p_conversation_id: string
          p_operation: string
          p_review_version: number
        }
        Returns: boolean
      }
      mark_invitation_email_sent: {
        Args: { p_invitation_id: string }
        Returns: undefined
      }
      mark_knowledge_publication_remote_started: {
        Args: { job_id: string; worker_id: string }
        Returns: undefined
      }
      match_knowledge_chunks_for_sources: {
        Args: {
          p_query_embedding: string
          p_result_limit?: number
          p_similarity_threshold?: number
          p_source_ids: string[]
        }
        Returns: {
          chunk_id: string
          content: string
          location: Json
          similarity: number
          source_id: string
          source_title: string
        }[]
      }
      prepare_web_scrape_promotion: {
        Args: {
          p_actor_id: string
          p_candidate_revision_id: string
          p_content_checksum: string
          p_content_storage_bucket: string
          p_content_storage_path: string
          p_ctx_id: string
          p_ctx_slug: string
          p_lease_seconds?: number
          p_portal: string
          p_revision_id: string
          p_title_snapshot: string
          p_worker_id: string
        }
        Returns: {
          job_id: string
          revision_id: string
          source_id: string
        }[]
      }
      purge_expired_agent_data: {
        Args: { now_at?: string }
        Returns: undefined
      }
      purge_web_scrape_job_options: {
        Args: { job_id: string; worker_id: string }
        Returns: undefined
      }
      record_mcp_health: {
        Args: {
          p_actor_id: string
          p_connection_id: string
          p_health_metadata: Json
          p_institution_id: string
          p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          p_status: Database["public"]["Enums"]["connection_status"]
        }
        Returns: undefined
      }
      refresh_knowledge_batch_status: {
        Args: { p_batch_id: string }
        Returns: Database["public"]["Enums"]["knowledge_batch_status"]
      }
      reject_knowledge_draft: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_draft_id: string
          p_error_code: string
          p_error_message: string
          p_portal: string
        }
        Returns: undefined
      }
      renew_attachment_job_lease: {
        Args: { job_id: string; lease_seconds?: number; worker_id: string }
        Returns: boolean
      }
      renew_knowledge_job_lease: {
        Args: { job_id: string; lease_seconds: number; worker_id: string }
        Returns: boolean
      }
      renew_knowledge_publication_lease: {
        Args: { job_id: string; lease_seconds: number; worker_id: string }
        Returns: boolean
      }
      renew_web_scrape_attempt_lease: {
        Args: { attempt_id: string; lease_seconds: number; worker_id: string }
        Returns: string
      }
      reparse_knowledge_source: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_portal: string
          p_source_id: string
        }
        Returns: {
          draft_id: string
          job_id: string
        }[]
      }
      replace_attachment_review: {
        Args: {
          p_assignments: Json
          p_conversation_id: string
          p_expected_review_version: number
          p_operation: string
        }
        Returns: number
      }
      replace_mcp_discovery:
        | {
            Args: {
              actor_id: string
              connection_id: string
              health: Json
              target_institution_id: string
              tools: Json
            }
            Returns: number
          }
        | {
            Args: {
              p_actor_id: string
              p_connection_id: string
              p_health: Json
              p_institution_id: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_tools: Json
            }
            Returns: number
          }
      request_agent_conversation_cleanup: {
        Args: { binding_hash: string; conversation_id: string }
        Returns: undefined
      }
      request_knowledge_publication: {
        Args: {
          p_action: Database["public"]["Enums"]["knowledge_publication_action"]
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_key: string
          p_portal: string
          p_source_id: string
        }
        Returns: {
          job_id: string
          pending_action: string
          publication_state: string
          source_id: string
        }[]
      }
      request_lightrag_source_deactivation: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_portal: string
          p_source_id: string
        }
        Returns: undefined
      }
      request_web_scrape_cancel: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_job_id: string
          p_key: string
          p_portal: string
        }
        Returns: string
      }
      request_web_scrape_retry: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_job_id: string
          p_key: string
          p_portal: string
        }
        Returns: string
      }
      request_web_scrape_review: {
        Args: {
          p_actor_id: string
          p_checksum: string
          p_ctx_id: string
          p_ctx_slug: string
          p_decisions: Json
          p_job_id: string
          p_key: string
          p_portal: string
        }
        Returns: string
      }
      reset_knowledge_draft: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_draft_id: string
          p_portal: string
        }
        Returns: undefined
      }
      restore_skill:
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_skill_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_skill_id: string
            }
            Returns: Json
          }
      resume_or_create_agent_conversation:
        | {
            Args: {
              agent_id: string
              agent_version_id: string
              binding_hash: string
              expires_at: string
              institution_id: string
            }
            Returns: {
              created_at: string
              id: string
              session_status: string
              version: number
            }[]
          }
        | {
            Args: {
              agent_id: string
              agent_version_id?: string
              binding_hash: string
              expires_at: string
              institution_id: string
            }
            Returns: {
              created_at: string
              id: string
              session_status: string
              version: number
            }[]
          }
      retry_knowledge_parse: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_portal: string
          p_source_id: string
        }
        Returns: string
      }
      revoke_undelivered_invitation: {
        Args: { p_invitation_id: string }
        Returns: undefined
      }
      rollback_lightrag_reindex_campaign: {
        Args: { campaign_id: string }
        Returns: undefined
      }
      save_knowledge_draft: {
        Args: {
          p_actor_id: string
          p_ctx_id: string
          p_ctx_slug: string
          p_draft_id: string
          p_edited_markdown_path: string
          p_expected_version: number
          p_portal: string
        }
        Returns: number
      }
      save_knowledge_source_revision: {
        Args: {
          p_actor_id: string
          p_content_checksum: string
          p_content_storage_bucket: string
          p_content_storage_path: string
          p_ctx_id: string
          p_ctx_slug: string
          p_expected_edit_version: number
          p_portal: string
          p_revision_id: string
          p_source_id: string
          p_title_snapshot: string
        }
        Returns: {
          edit_version: number
          job_id: string
          revision_id: string
          revision_number: number
        }[]
      }
      save_live_agent_config:
        | {
            Args: {
              p_actor_id: string
              p_agent_id: string
              p_description: string
              p_expected_lock_version: number
              p_fallback_message: string
              p_institution_id: string
              p_instructions: string
              p_name: string
              p_scenarios?: Json
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_agent_id: string
              p_description: string
              p_expected_lock_version: number
              p_fallback_message: string
              p_institution_id: string
              p_instructions: string
              p_name: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_scenarios?: Json
            }
            Returns: Json
          }
      set_knowledge_cutover_state: {
        Args: { p_checkpoint: string; p_mode: string }
        Returns: undefined
      }
      set_mcp_tool_active: {
        Args: {
          p_actor_id: string
          p_connection_id: string
          p_institution_id: string
          p_is_active: boolean
          p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
          p_tool_id: string
        }
        Returns: undefined
      }
      set_skill_publication:
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_skill_id: string
              p_target_status: Database["public"]["Enums"]["skill_publication_status"]
            }
            Returns: Json
          }
        | {
            Args: {
              p_actor_id: string
              p_expected_lock_version: number
              p_institution_id: string
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_skill_id: string
              p_target_status: Database["public"]["Enums"]["skill_publication_status"]
            }
            Returns: Json
          }
      touch_agent_session: {
        Args: { binding_hash: string; conversation_id: string }
        Returns: undefined
      }
      transition_web_scrape_result: {
        Args: {
          expected_state: Database["public"]["Enums"]["web_scrape_result_state"]
          next_state: Database["public"]["Enums"]["web_scrape_result_state"]
          result_id: string
          worker_id: string
        }
        Returns: {
          attempt: number
          attempt_id: string
          attributes: Json
          available_artifacts: string[]
          byte_size: number | null
          candidate_document_key: string | null
          candidate_workspace_key: string | null
          canonical_url: string
          created_at: string
          derivative_storage_key: string | null
          description: string | null
          expires_at: string | null
          failed_phase: string | null
          failure_code: string | null
          final_url: string | null
          firecrawl_metadata: Json
          id: string
          images: string[]
          index_lease_expires_at: string | null
          index_lease_owner: string | null
          item_id: string
          job_id: string
          knowledge_source_id: string | null
          knowledge_space_id: string
          links: string[]
          markdown_excerpt: string | null
          media_type: string | null
          metadata: Json
          normalized_checksum: string | null
          normalized_storage_key: string | null
          original_storage_key: string | null
          pipeline_hash: string | null
          promoted_revision_id: string | null
          raw_checksum: string | null
          result_kind: Database["public"]["Enums"]["web_scrape_result_kind"]
          retryable: boolean
          reviewed_at: string | null
          reviewed_by: string | null
          run_id: string
          state: Database["public"]["Enums"]["web_scrape_result_state"]
          title: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "web_scrape_item_revisions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      update_knowledge_job_progress: {
        Args: { p_job_id: string; p_progress: number; p_worker_id: string }
        Returns: undefined
      }
      update_mcp_connection:
        | {
            Args: {
              actor_id: string
              connection_id: string
              new_auth_type: Database["public"]["Enums"]["mcp_auth_type"]
              new_credential_iv: string
              new_credential_tag: string
              new_encrypted_credential: string
              new_endpoint: string
              new_name: string
              new_reference_adapter: boolean
              replace_credential: boolean
              target_institution_id: string
            }
            Returns: string
          }
        | {
            Args: {
              p_actor_id: string
              p_connection_id: string
              p_institution_id: string
              p_new_auth_type: Database["public"]["Enums"]["mcp_auth_type"]
              p_new_credential_iv: string
              p_new_credential_tag: string
              p_new_encrypted_credential: string
              p_new_endpoint: string
              p_new_name: string
              p_new_reference_adapter: boolean
              p_owner_scope: Database["public"]["Enums"]["skill_owner_scope"]
              p_replace_credential: boolean
            }
            Returns: string
          }
      web_scrape_cutover_try_lock: { Args: never; Returns: boolean }
      web_scrape_cutover_unlock: { Args: never; Returns: undefined }
    }
    Enums: {
      agent_attachment_state:
        | "uploading"
        | "validating"
        | "processing"
        | "ready"
        | "attached_to_form"
        | "submitted"
        | "rejected"
        | "failed"
        | "expired"
        | "deleted"
      agent_message_role: "user" | "assistant"
      agent_message_status: "committed" | "failed"
      agent_status: "draft" | "published"
      agent_turn_status: "running" | "completed" | "failed" | "unknown"
      connection_status: "unknown" | "healthy" | "unhealthy"
      institution_status: "active" | "inactive"
      invitation_delivery_status: "sending" | "sent"
      invitation_status: "pending" | "accepted" | "expired" | "revoked"
      job_status:
        | "pending"
        | "processing"
        | "ready"
        | "completed"
        | "failed"
        | "superseded"
      knowledge_batch_status:
        | "uploading"
        | "parsing"
        | "review"
        | "indexing"
        | "completed"
        | "partial_failure"
        | "failed"
      knowledge_job_operation:
        | "index_revision"
        | "parse_document"
        | "delete_document"
      knowledge_publication_action: "publish" | "unpublish"
      knowledge_publication_job_state:
        | "pending"
        | "processing"
        | "completed"
        | "failed"
      knowledge_review_status:
        | "parsing"
        | "awaiting_review"
        | "rejected"
        | "approved"
        | "parse_failed"
      knowledge_serving_state:
        | "not_serving"
        | "serving"
        | "pending_deactivation"
        | "deactivated"
      lightrag_document_state:
        | "pending"
        | "processing"
        | "processed"
        | "serving"
        | "deleting"
        | "deleted"
        | "failed"
      mcp_auth_type: "none" | "bearer_token"
      membership_status: "active" | "inactive"
      platform_role: "platform_admin"
      processing_status:
        | "pending"
        | "uploaded"
        | "parsing"
        | "awaiting_review"
        | "rejected"
        | "approved"
        | "indexing"
        | "parse_failed"
        | "index_failed"
        | "processing"
        | "ready"
        | "failed"
        | "superseded"
      run_status: "passed" | "failed" | "unknown" | "confirmation_required"
      run_target: "draft" | "active_version"
      skill_owner_scope: "platform" | "institution"
      skill_publication_status: "published" | "unpublished"
      source_kind: "file" | "text" | "url" | "web"
      web_scrape_bulk_action: "keep" | "discard" | "reprocess" | "retry"
      web_scrape_bulk_item_state:
        | "pending"
        | "processing"
        | "succeeded"
        | "failed"
      web_scrape_bulk_state:
        | "pending"
        | "processing"
        | "completed"
        | "completed_with_errors"
        | "failed"
      web_scrape_config_state: "active" | "paused" | "disabled"
      web_scrape_job_state:
        | "queued"
        | "scraping"
        | "needs_review"
        | "failed"
        | "cancelled"
        | "retrying"
        | "indexing"
        | "purging"
        | "completed"
      web_scrape_operation: "scrape" | "batch_scrape" | "map" | "crawl"
      web_scrape_result_kind: "content" | "discovery"
      web_scrape_result_state:
        | "discovered"
        | "processing"
        | "needs_review"
        | "failed"
        | "retrying"
        | "indexing"
        | "indexed"
        | "rejected"
      web_scrape_run_item_outcome:
        | "discovered"
        | "skipped"
        | "processed"
        | "failed"
      web_scrape_run_state:
        | "queued"
        | "claiming"
        | "submitted"
        | "acquiring"
        | "processing"
        | "cancelling"
        | "completed"
        | "completed_with_errors"
        | "failed"
        | "cancelled"
      web_scrape_trigger: "manual" | "schedule" | "map_selection" | "rescrape"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      agent_attachment_state: [
        "uploading",
        "validating",
        "processing",
        "ready",
        "attached_to_form",
        "submitted",
        "rejected",
        "failed",
        "expired",
        "deleted",
      ],
      agent_message_role: ["user", "assistant"],
      agent_message_status: ["committed", "failed"],
      agent_status: ["draft", "published"],
      agent_turn_status: ["running", "completed", "failed", "unknown"],
      connection_status: ["unknown", "healthy", "unhealthy"],
      institution_status: ["active", "inactive"],
      invitation_delivery_status: ["sending", "sent"],
      invitation_status: ["pending", "accepted", "expired", "revoked"],
      job_status: [
        "pending",
        "processing",
        "ready",
        "completed",
        "failed",
        "superseded",
      ],
      knowledge_batch_status: [
        "uploading",
        "parsing",
        "review",
        "indexing",
        "completed",
        "partial_failure",
        "failed",
      ],
      knowledge_job_operation: [
        "index_revision",
        "parse_document",
        "delete_document",
      ],
      knowledge_publication_action: ["publish", "unpublish"],
      knowledge_publication_job_state: [
        "pending",
        "processing",
        "completed",
        "failed",
      ],
      knowledge_review_status: [
        "parsing",
        "awaiting_review",
        "rejected",
        "approved",
        "parse_failed",
      ],
      knowledge_serving_state: [
        "not_serving",
        "serving",
        "pending_deactivation",
        "deactivated",
      ],
      lightrag_document_state: [
        "pending",
        "processing",
        "processed",
        "serving",
        "deleting",
        "deleted",
        "failed",
      ],
      mcp_auth_type: ["none", "bearer_token"],
      membership_status: ["active", "inactive"],
      platform_role: ["platform_admin"],
      processing_status: [
        "pending",
        "uploaded",
        "parsing",
        "awaiting_review",
        "rejected",
        "approved",
        "indexing",
        "parse_failed",
        "index_failed",
        "processing",
        "ready",
        "failed",
        "superseded",
      ],
      run_status: ["passed", "failed", "unknown", "confirmation_required"],
      run_target: ["draft", "active_version"],
      skill_owner_scope: ["platform", "institution"],
      skill_publication_status: ["published", "unpublished"],
      source_kind: ["file", "text", "url", "web"],
      web_scrape_bulk_action: ["keep", "discard", "reprocess", "retry"],
      web_scrape_bulk_item_state: [
        "pending",
        "processing",
        "succeeded",
        "failed",
      ],
      web_scrape_bulk_state: [
        "pending",
        "processing",
        "completed",
        "completed_with_errors",
        "failed",
      ],
      web_scrape_config_state: ["active", "paused", "disabled"],
      web_scrape_job_state: [
        "queued",
        "scraping",
        "needs_review",
        "failed",
        "cancelled",
        "retrying",
        "indexing",
        "purging",
        "completed",
      ],
      web_scrape_operation: ["scrape", "batch_scrape", "map", "crawl"],
      web_scrape_result_kind: ["content", "discovery"],
      web_scrape_result_state: [
        "discovered",
        "processing",
        "needs_review",
        "failed",
        "retrying",
        "indexing",
        "indexed",
        "rejected",
      ],
      web_scrape_run_item_outcome: [
        "discovered",
        "skipped",
        "processed",
        "failed",
      ],
      web_scrape_run_state: [
        "queued",
        "claiming",
        "submitted",
        "acquiring",
        "processing",
        "cancelling",
        "completed",
        "completed_with_errors",
        "failed",
        "cancelled",
      ],
      web_scrape_trigger: ["manual", "schedule", "map_selection", "rescrape"],
    },
  },
} as const
