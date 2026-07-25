type Vector = string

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
      agent_knowledge_scopes: {
        Row: {
          agent_id: string
          created_at: string
          id: string
          institution_id: string
          is_required: boolean
          skill_id: string | null
          source_id: string
        }
        Insert: {
          agent_id: string
          created_at?: string
          id?: string
          institution_id: string
          is_required?: boolean
          skill_id?: string | null
          source_id: string
        }
        Update: {
          agent_id?: string
          created_at?: string
          id?: string
          institution_id?: string
          is_required?: boolean
          skill_id?: string | null
          source_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_knowledge_scopes_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "agent_knowledge_scopes_skill_id_institution_id_fkey"
            columns: ["skill_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "agent_knowledge_scopes_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
          },
        ]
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
            foreignKeyName: "agent_test_scenarios_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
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
      agent_conversations: {
        Row: {
          agent_id: string
          agent_version_id: string
          binding_hash: string
          created_at: string
          expires_at: string
          id: string
          institution_id: string
          public_state: string
          session_status: string
          updated_at: string
          version: number
        }
        Insert: {
          agent_id: string
          agent_version_id: string
          binding_hash: string
          created_at?: string
          expires_at: string
          id?: string
          institution_id: string
          public_state: string
          session_status?: string
          updated_at?: string
          version?: number
        }
        Update: {
          agent_id?: string
          agent_version_id?: string
          binding_hash?: string
          created_at?: string
          expires_at?: string
          id?: string
          institution_id?: string
          public_state?: string
          session_status?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_conversations_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "agent_conversations_agent_version_id_institution_id_fkey"
            columns: ["agent_version_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_versions"
            referencedColumns: ["id", "institution_id"]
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
          role: string
          status: string
        }
        Insert: {
          citations?: Json
          content: string
          conversation_id: string
          created_at?: string
          id?: string
          ordinal: number
          role: string
          status: string
        }
        Update: {
          citations?: Json
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          ordinal?: number
          role?: string
          status?: string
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
      agent_sensitive_values: {
        Row: {
          authentication_tag: string
          ciphertext: string
          conversation_id: string
          created_at: string
          deleted_at: string | null
          expires_at: string
          field_key: string
          id: string
          iv: string
          purpose: string
        }
        Insert: {
          authentication_tag: string
          ciphertext: string
          conversation_id: string
          created_at?: string
          deleted_at?: string | null
          expires_at: string
          field_key: string
          id?: string
          iv: string
          purpose: string
        }
        Update: {
          authentication_tag?: string
          ciphertext?: string
          conversation_id?: string
          created_at?: string
          deleted_at?: string | null
          expires_at?: string
          field_key?: string
          id?: string
          iv?: string
          purpose?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_sensitive_values_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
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
          status: string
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
          status: string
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
          status?: string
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
            foreignKeyName: "agent_versions_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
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
          schema_version: number
          updated_at: string
          workflow_engine_snapshot: Json
          workflow_snapshot: Json
        }
        Insert: {
          conversation_id: string
          conversation_version: number
          created_at?: string
          schema_version: number
          updated_at?: string
          workflow_engine_snapshot: Json
          workflow_snapshot: Json
        }
        Update: {
          conversation_id?: string
          conversation_version?: number
          created_at?: string
          schema_version?: number
          updated_at?: string
          workflow_engine_snapshot?: Json
          workflow_snapshot?: Json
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
          artifact_authentication_tag: string
          artifact_iv: string
          attachment_id: string
          created_at: string
          encrypted_artifact_ref: string
          expires_at: string
          id: string
          location_summary: string
          parser_version: string
          processing_state: string
          retrieval_namespace: string
        }
        Insert: {
          artifact_authentication_tag: string
          artifact_iv: string
          attachment_id: string
          created_at?: string
          encrypted_artifact_ref: string
          expires_at: string
          id?: string
          location_summary?: string
          parser_version: string
          processing_state?: string
          retrieval_namespace: string
        }
        Update: {
          artifact_authentication_tag?: string
          artifact_iv?: string
          attachment_id?: string
          created_at?: string
          encrypted_artifact_ref?: string
          expires_at?: string
          id?: string
          location_summary?: string
          parser_version?: string
          processing_state?: string
          retrieval_namespace?: string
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
          created_at: string
          delivery_id: string | null
          field_key: string
          id: string
          message_id: string | null
          operation: string
          review_version: number | null
        }
        Insert: {
          attachment_id: string
          created_at?: string
          delivery_id?: string | null
          field_key: string
          id?: string
          message_id?: string | null
          operation: string
          review_version?: number | null
        }
        Update: {
          attachment_id?: string
          created_at?: string
          delivery_id?: string | null
          field_key?: string
          id?: string
          message_id?: string | null
          operation?: string
          review_version?: number | null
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
      agents: {
        Row: {
          active_version_id: string | null
          created_at: string
          created_by: string
          description: string
          fallback_message: string
          id: string
          institution_id: string
          instructions: string
          lock_version: number
          name: string
          status: Database["public"]["Enums"]["agent_status"]
          updated_at: string
          updated_by: string
        }
        Insert: {
          active_version_id?: string | null
          created_at?: string
          created_by: string
          description?: string
          fallback_message?: string
          id?: string
          institution_id: string
          instructions?: string
          lock_version?: number
          name: string
          status?: Database["public"]["Enums"]["agent_status"]
          updated_at?: string
          updated_by: string
        }
        Update: {
          active_version_id?: string | null
          created_at?: string
          created_by?: string
          description?: string
          fallback_message?: string
          id?: string
          institution_id?: string
          instructions?: string
          lock_version?: number
          name?: string
          status?: Database["public"]["Enums"]["agent_status"]
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "agents_active_version_fk"
            columns: ["active_version_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_versions"
            referencedColumns: ["id", "institution_id"]
          },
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
      lightrag_document_mappings: {
        Row: {
          id: string
          institution_id: string
          agent_id: string
          source_id: string
          revision_id: string
          workspace_key: string
          document_key: string
          content_checksum: string
          pipeline_hash: string
          state: Database["public"]["Enums"]["lightrag_document_state"]
          adapter_status: Json
          last_error: Json | null
          serving_at: string | null
          deleted_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          institution_id: string
          agent_id: string
          source_id: string
          revision_id: string
          workspace_key: string
          document_key: string
          content_checksum: string
          pipeline_hash: string
          state?: Database["public"]["Enums"]["lightrag_document_state"]
          adapter_status?: Json
          last_error?: Json | null
          serving_at?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          institution_id?: string
          agent_id?: string
          source_id?: string
          revision_id?: string
          workspace_key?: string
          document_key?: string
          content_checksum?: string
          pipeline_hash?: string
          state?: Database["public"]["Enums"]["lightrag_document_state"]
          adapter_status?: Json
          last_error?: Json | null
          serving_at?: string | null
          deleted_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lightrag_document_mappings_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lightrag_document_mappings_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "lightrag_document_mappings_revision_id_institution_id_fkey"
            columns: ["revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "institution_id"]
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
          institution_id: string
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
          institution_id: string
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
          institution_id?: string
          location?: Json
          revision_id?: string
          source_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_chunks_revision_id_institution_id_fkey"
            columns: ["revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_chunks_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      knowledge_ingestion_batches: {
        Row: {
          activated_at: string | null
          agent_id: string
          agent_version_id: string
          created_at: string
          embedding_dimensions: number
          id: string
          institution_id: string
          node_count: number
          pipeline_hash: string
          revision_id: string
          skill_id: string | null
          source_id: string
          status: string
          validation: Json
        }
        Insert: {
          activated_at?: string | null
          agent_id: string
          agent_version_id: string
          created_at?: string
          embedding_dimensions?: number
          id?: string
          institution_id: string
          node_count?: number
          pipeline_hash: string
          revision_id: string
          skill_id?: string | null
          source_id: string
          status?: string
          validation?: Json
        }
        Update: {
          activated_at?: string | null
          agent_id?: string
          agent_version_id?: string
          created_at?: string
          embedding_dimensions?: number
          id?: string
          institution_id?: string
          node_count?: number
          pipeline_hash?: string
          revision_id?: string
          skill_id?: string | null
          source_id?: string
          status?: string
          validation?: Json
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_ingestion_batches_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_ingestion_batches_agent_version_id_institution_id_fkey"
            columns: ["agent_version_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agent_versions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_ingestion_batches_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_ingestion_batches_revision_id_institution_id_fkey"
            columns: ["revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_ingestion_batches_skill_id_institution_id_fkey"
            columns: ["skill_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_ingestion_batches_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      llamaindex_nodes: {
        Row: {
          content: string
          created_at: string
          embedding: Vector
          id: string
          ingestion_batch_id: string
          metadata: Json
        }
        Insert: {
          content: string
          created_at?: string
          embedding: Vector
          id: string
          ingestion_batch_id?: string
          metadata: Json
        }
        Update: {
          content?: string
          created_at?: string
          embedding?: Vector
          id?: string
          ingestion_batch_id?: string
          metadata?: Json
        }
        Relationships: [
          {
            foreignKeyName: "llamaindex_nodes_ingestion_batch_id_fkey"
            columns: ["ingestion_batch_id"]
            isOneToOne: false
            referencedRelation: "knowledge_ingestion_batches"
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
          error: Json | null
          id: string
          idempotency_key: string
          institution_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          mapping_id: string | null
          max_attempts: number | null
          operation: Database["public"]["Enums"]["knowledge_job_operation"]
          progress: number
          revision_id: string
          source_id: string
          started_at: string | null
          status: Database["public"]["Enums"]["job_status"]
        }
        Insert: {
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          error?: Json | null
          id?: string
          idempotency_key?: string
          institution_id: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          mapping_id?: string | null
          max_attempts?: number | null
          operation?: Database["public"]["Enums"]["knowledge_job_operation"]
          progress?: number
          revision_id: string
          source_id: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["job_status"]
        }
        Update: {
          attempt?: number
          available_at?: string
          completed_at?: string | null
          created_at?: string
          error?: Json | null
          id?: string
          idempotency_key?: string
          institution_id?: string
          lease_expires_at?: string | null
          lease_owner?: string | null
          mapping_id?: string | null
          max_attempts?: number | null
          operation?: Database["public"]["Enums"]["knowledge_job_operation"]
          progress?: number
          revision_id?: string
          source_id?: string
          started_at?: string | null
          status?: Database["public"]["Enums"]["job_status"]
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_jobs_revision_id_institution_id_fkey"
            columns: ["revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_jobs_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      knowledge_source_revisions: {
        Row: {
          activated_at: string | null
          chunk_count: number
          content_checksum: string | null
          created_at: string
          error: Json | null
          id: string
          institution_id: string
          revision_number: number
          serving_state: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id: string
          status: Database["public"]["Enums"]["processing_status"]
        }
        Insert: {
          activated_at?: string | null
          chunk_count?: number
          content_checksum?: string | null
          created_at?: string
          error?: Json | null
          id?: string
          institution_id: string
          revision_number: number
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id: string
          status?: Database["public"]["Enums"]["processing_status"]
        }
        Update: {
          activated_at?: string | null
          chunk_count?: number
          content_checksum?: string | null
          created_at?: string
          error?: Json | null
          id?: string
          institution_id?: string
          revision_number?: number
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_id?: string
          status?: Database["public"]["Enums"]["processing_status"]
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_source_revisions_source_id_institution_id_fkey"
            columns: ["source_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_sources"
            referencedColumns: ["id", "institution_id"]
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
          id: string
          institution_id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["source_kind"]
          last_error: Json | null
          mime_type: string | null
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
          id?: string
          institution_id: string
          is_active?: boolean
          kind: Database["public"]["Enums"]["source_kind"]
          last_error?: Json | null
          mime_type?: string | null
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
          id?: string
          institution_id?: string
          is_active?: boolean
          kind?: Database["public"]["Enums"]["source_kind"]
          last_error?: Json | null
          mime_type?: string | null
          serving_state?: Database["public"]["Enums"]["knowledge_serving_state"]
          source_url?: string | null
          status?: Database["public"]["Enums"]["processing_status"]
          storage_path?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_sources_active_revision_fk"
            columns: ["active_revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "knowledge_source_revisions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "knowledge_sources_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "knowledge_sources_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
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
          institution_id: string
          last_checked_at: string | null
          name: string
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
          institution_id: string
          last_checked_at?: string | null
          name: string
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
          institution_id?: string
          last_checked_at?: string | null
          name?: string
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
            foreignKeyName: "mcp_mutation_idempotency_tool_id_institution_id_fkey"
            columns: ["tool_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "mcp_tools"
            referencedColumns: ["id", "institution_id"]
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
          institution_id: string
          is_active: boolean
          name: string
        }
        Insert: {
          capability_metadata?: Json
          connection_id: string
          created_at?: string
          description?: string
          discovery_revision: number
          id?: string
          input_schema: Json
          institution_id: string
          is_active?: boolean
          name: string
        }
        Update: {
          capability_metadata?: Json
          connection_id?: string
          created_at?: string
          description?: string
          discovery_revision?: number
          id?: string
          input_schema?: Json
          institution_id?: string
          is_active?: boolean
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "mcp_tools_connection_id_institution_id_fkey"
            columns: ["connection_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "mcp_connections"
            referencedColumns: ["id", "institution_id"]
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
            foreignKeyName: "sandbox_runs_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "sandbox_runs_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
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
      skill_mcp_tools: {
        Row: {
          created_at: string
          id: string
          institution_id: string
          is_mutation: boolean
          is_required: boolean
          requires_confirmation: boolean
          skill_id: string
          tool_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          institution_id: string
          is_mutation?: boolean
          is_required?: boolean
          requires_confirmation?: boolean
          skill_id: string
          tool_id: string
        }
        Update: {
          created_at?: string
          id?: string
          institution_id?: string
          is_mutation?: boolean
          is_required?: boolean
          requires_confirmation?: boolean
          skill_id?: string
          tool_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_mcp_tools_skill_id_institution_id_fkey"
            columns: ["skill_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "skill_mcp_tools_tool_id_institution_id_fkey"
            columns: ["tool_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "mcp_tools"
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
          institution_id: string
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
          institution_id: string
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
          institution_id?: string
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
          institution_id: string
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
          institution_id: string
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
          institution_id?: string
          is_text?: boolean
          mime_type?: string
          path?: string
          revision_id?: string
          storage_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_files_revision_id_institution_id_fkey"
            columns: ["revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skill_package_revisions"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      skill_evaluation_sessions: {
        Row: {
          id: string
          institution_id: string
          agent_id: string
          skill_revision_id: string
          state: string
          callback_token: string
          callback_secret: string
          mcp_confirmation_secret: string
          classification_revision: number
          workspace_key: string
          created_at: string
          expires_at: string
        }
        Insert: {
          id?: string
          institution_id: string
          agent_id: string
          skill_revision_id: string
          state?: string
          callback_token: string
          callback_secret: string
          mcp_confirmation_secret: string
          classification_revision: number
          workspace_key: string
          created_at?: string
          expires_at: string
        }
        Update: {
          id?: string
          institution_id?: string
          agent_id?: string
          skill_revision_id?: string
          state?: string
          callback_token?: string
          callback_secret?: string
          mcp_confirmation_secret?: string
          classification_revision?: number
          workspace_key?: string
          created_at?: string
          expires_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_evaluation_sessions_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
            referencedColumns: ["id"]
          },
        ]
      }
      skill_revisions: {
        Row: {
          id: string
          skill_id: string
          classification_revision: number
          tools: Json
          created_at: string
        }
        Insert: {
          id?: string
          skill_id: string
          classification_revision: number
          tools?: Json
          created_at?: string
        }
        Update: {
          id?: string
          skill_id?: string
          classification_revision?: number
          tools?: Json
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_revisions_skill_id_fkey"
            columns: ["skill_id"]
            isOneToOne: false
            referencedRelation: "skills"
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
          institution_id: string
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
          institution_id: string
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
          institution_id?: string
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
            foreignKeyName: "skill_package_revisions_package_id_institution_id_fkey"
            columns: ["package_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skill_packages"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
      skill_package_upload_files: {
        Row: {
          byte_size: number
          checksum: string
          created_at: string
          id: string
          is_text: boolean
          mime_type: string
          path: string
          storage_key: string
          upload_id: string
        }
        Insert: {
          byte_size: number
          checksum: string
          created_at?: string
          id?: string
          is_text?: boolean
          mime_type: string
          path: string
          storage_key: string
          upload_id: string
        }
        Update: {
          byte_size?: number
          checksum?: string
          created_at?: string
          id?: string
          is_text?: boolean
          mime_type?: string
          path?: string
          storage_key?: string
          upload_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_upload_files_upload_id_fkey"
            columns: ["upload_id"]
            isOneToOne: false
            referencedRelation: "skill_package_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      skill_package_uploads: {
        Row: {
          actor_id: string
          agent_id: string
          created_at: string
          expires_at: string
          id: string
          institution_id: string
          revision_id: string | null
          skill_id: string | null
        }
        Insert: {
          actor_id: string
          agent_id: string
          created_at?: string
          expires_at: string
          id?: string
          institution_id: string
          revision_id?: string | null
          skill_id?: string | null
        }
        Update: {
          actor_id?: string
          agent_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          institution_id?: string
          revision_id?: string | null
          skill_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "skill_package_uploads_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "skill_package_uploads_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "skill_package_uploads_institution_id_fkey"
            columns: ["institution_id"]
            isOneToOne: false
            referencedRelation: "institutions"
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
          institution_id: string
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
          institution_id: string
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
          institution_id?: string
          skill_id?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "skill_packages_active_revision_fk"
            columns: ["active_revision_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skill_package_revisions"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "skill_packages_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
          {
            foreignKeyName: "skill_packages_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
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
            foreignKeyName: "skill_packages_skill_id_institution_id_fkey"
            columns: ["skill_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "skills"
            referencedColumns: ["id", "institution_id"]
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
          created_at: string
          description: string
          id: string
          institution_id: string
          instructions: string
          is_active: boolean
          name: string
          package_id: string | null
          package_revision_id: string | null
          package_root_checksum: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          agent_id: string
          created_at?: string
          description?: string
          id?: string
          institution_id: string
          instructions?: string
          is_active?: boolean
          name: string
          package_id?: string | null
          package_revision_id?: string | null
          package_root_checksum?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          agent_id?: string
          created_at?: string
          description?: string
          id?: string
          institution_id?: string
          instructions?: string
          is_active?: boolean
          name?: string
          package_id?: string | null
          package_revision_id?: string | null
          package_root_checksum?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "skills_agent_id_institution_id_fkey"
            columns: ["agent_id", "institution_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id", "institution_id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_invitation: { Args: { invitation_id: string }; Returns: string }
      activate_knowledge_ingestion_batches: {
        Args: {
          revision_id: string
          expected_batch_ids: string[]
        }
        Returns: undefined
      }
      activate_lightrag_revision: {
        Args: {
          job_id: string
          worker_id: string
          expected_mapping_ids: string[]
        }
        Returns: undefined
      }
      claim_knowledge_job: {
        Args: { lease_seconds?: number; worker_id: string }
        Returns: {
          attempt: number
          available_at: string
          completed_at: string | null
          created_at: string
          error: Json | null
          id: string
          idempotency_key: string
          institution_id: string
          lease_expires_at: string | null
          lease_owner: string | null
          mapping_id: string | null
          max_attempts: number | null
          operation: Database["public"]["Enums"]["knowledge_job_operation"]
          progress: number
          revision_id: string
          source_id: string
          started_at: string | null
          status: Database["public"]["Enums"]["job_status"]
        }[]
        SetofOptions: {
          from: "*"
          to: "knowledge_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      complete_lightrag_document_delete: {
        Args: {
          job_id: string
          worker_id: string
          mapping_id: string
        }
        Returns: undefined
      }
      claim_mcp_mutation_idempotency: {
        Args: {
          idempotency_key: string
          target_institution_id: string
          target_tool_id: string
        }
        Returns: boolean
      }
      commit_agent_workflow_boundary: {
        Args: {
          p_conversation_id: string
          p_turn_id: string
          p_expected_version: number
          p_state: string
          p_workflow_snapshot: Json
          p_workflow_engine_snapshot: Json
          p_messages: Json
          p_event_type: string
          p_event_outcome: string
          p_event_metadata: Json
          p_correlation_id: string
        }
        Returns: {
          new_version: number
          message_ids: string[]
        }[]
      }
      complete_knowledge_job: {
        Args: { job_id: string; worker_id: string }
        Returns: undefined
      }
      consume_agent_rate_limit: {
        Args: {
          bucket_key: string
          maximum: number
          window_seconds: number
        }
        Returns: boolean
      }
      create_knowledge_revision: {
        Args: {
          actor_id: string
          source_id: string
          target_institution_id: string
        }
        Returns: {
          job_id: string
          revision_id: string
          revision_number: number
        }[]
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
      deactivate_knowledge_source: {
        Args: {
          actor_id: string
          source_id: string
          target_institution_id: string
        }
        Returns: undefined
      }
      delete_agent_conversation: {
        Args: {
          target_conversation_id: string
          target_binding_hash: string
        }
        Returns: undefined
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
      mark_invitation_email_sent: {
        Args: { p_invitation_id: string }
        Returns: undefined
      }
      match_documents: {
        Args: {
          query_embedding: Vector
          match_count: number
          filter: Json
        }
        Returns: {
          content: string
          embedding: Vector
          id: string
          metadata: Json
          similarity: number
        }[]
      }
      match_knowledge_chunks: {
        Args: {
          query_embedding: string
          result_limit?: number
          similarity_threshold?: number
          target_agent_id: string
          target_institution_id: string
          target_skill_id: string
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
      match_knowledge_chunks_for_sources: {
        Args: {
          allowed_source_ids: string[]
          query_embedding: string
          result_limit?: number
          similarity_threshold?: number
          target_institution_id: string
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
      publish_agent: {
        Args: {
          actor_id: string
          expected_lock_version: number
          snapshot: Json
          target_agent_id: string
          target_institution_id: string
        }
        Returns: {
          version_id: string
          version_number: number
        }[]
      }
      purge_expired_agent_data: {
        Args: {
          now_at?: string
        }
        Returns: undefined
      }
      reindex_knowledge_source: {
        Args: {
          actor_id: string
          source_id: string
          target_institution_id: string
        }
        Returns: {
          job_id: string
          revision_id: string
          revision_number: number
        }[]
      }
      request_lightrag_source_deactivation: {
        Args: {
          actor_id: string
          target_institution_id: string
          source_id: string
        }
        Returns: undefined
      }
      renew_knowledge_job_lease: {
        Args: { job_id: string; lease_seconds?: number; worker_id: string }
        Returns: boolean
      }
      replace_mcp_discovery: {
        Args: {
          actor_id: string
          connection_id: string
          health: Json
          target_institution_id: string
          tools: Json
        }
        Returns: number
      }
      replace_mcp_tool_mappings: {
        Args: {
          actor_id: string
          connection_id: string
          mappings: Json
          target_institution_id: string
        }
        Returns: number
      }
      revoke_undelivered_invitation: {
        Args: { p_invitation_id: string }
        Returns: undefined
      }
      rollback_agent: {
        Args: {
          actor_id: string
          target_agent_id: string
          target_institution_id: string
          target_version_id: string
        }
        Returns: string
      }
      claim_skill_package_cleanup_jobs: {
        Args: {
          max_count?: number
        }
        Returns: {
          actor_id: string
          attempt_count: number
          available_at: string
          completed_at: string | null
          created_at: string
          id: string
          institution_id: string
          last_error: string | null
          object_keys: Json
          reason: string
        }[]
        SetofOptions: {
          from: "*"
          to: "skill_package_cleanup_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cleanup_expired_skill_package_uploads: {
        Args: Record<string, never>
        Returns: number
      }
      commit_skill_package_revision: {
        Args: {
          actor_id: string
          expected_lock_version: number
          skill_description?: string
          skill_name: string
          target_agent_id: string
          target_institution_id: string
          upload_id: string
        }
        Returns: {
          lock_version: number
          package_id: string
          revision_id: string
          skill_id: string
        }[]
      }
      duplicate_skill_with_package: {
        Args: {
          actor_id: string
          expected_lock_version: number
          new_skill_name: string
          source_skill_id: string
          target_agent_id: string
          target_institution_id: string
        }
        Returns: {
          lock_version: number
          package_id: string
          revision_id: string
          skill_id: string
        }[]
      }
      replace_skill_package_upload_files: {
        Args: {
          files: Json
          target_upload_id: string
        }
        Returns: undefined
      }
      save_agent_draft: {
        Args: {
          actor_id: string
          draft: Json
          expected_lock_version: number
          target_institution_id: string
        }
        Returns: number
      }
      update_mcp_connection: {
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
      create_web_scrape_config: {
        Args: {
          actor_id: string
          target_institution_id: string
          payload: Json
        }
        Returns: string
      }
      enqueue_web_scrape_run: {
        Args: {
          actor_id: string
          target_institution_id: string
          config_id: string
          run_trigger: string
          selected_urls: string[] | null
          requested_parent_run_id: string | null
        }
        Returns: string
      }
      create_web_scrape_bulk_operation: {
        Args: {
          actor_id: string
          target_institution_id: string
          requested_action: string
          revision_ids: string[]
          request_id: string
        }
        Returns: string
      }
      resume_or_create_agent_conversation: {
        Args: {
          binding_hash: string
          institution_id: string
          agent_id: string
          agent_version_id: string
          expires_at: string
        }
        Returns: {
          id: string
          version: number
          session_status: string
          created_at: string
        }[]
      }
      begin_agent_turn: {
        Args: {
          conversation_id: string
          expected_version: number
          idempotency_key: string
          request_hash: string
        }
        Returns: {
          kind: string
          turn_id: string | null
          actual_version: number
        }[]
      }
      touch_agent_session: {
        Args: {
          conversation_id: string
          binding_hash: string
        }
        Returns: undefined
      }
      request_agent_conversation_cleanup: {
        Args: {
          conversation_id: string
          binding_hash: string
        }
        Returns: undefined
      }
    }
    Enums: {
      agent_attachment_state: "uploading" | "validating" | "processing" | "ready" | "attached_to_form" | "submitted" | "rejected" | "failed" | "expired" | "deleted"
      agent_message_role: "user" | "assistant"
      agent_message_status: "committed" | "failed"
      agent_status: "draft" | "published"
      agent_turn_status: "running" | "completed" | "failed" | "unknown"
      connection_status: "unknown" | "healthy" | "unhealthy"
      institution_status: "active" | "inactive"
      invitation_delivery_status: "sending" | "sent"
      invitation_status: "pending" | "accepted" | "expired" | "revoked"
      job_status: "pending" | "processing" | "completed" | "failed"
      knowledge_batch_status: "building" | "validated" | "active" | "failed" | "disabled"
      mcp_auth_type: "none" | "bearer_token"
      membership_status: "active" | "inactive"
      platform_role: "platform_admin"
      processing_status: "pending" | "processing" | "ready" | "failed"
      run_status: "passed" | "failed" | "unknown" | "confirmation_required"
      run_target: "draft" | "active_version"
      source_kind: "file" | "text" | "url"
      lightrag_document_state: "pending" | "processing" | "processed" | "serving" | "deleting" | "deleted" | "failed"
      knowledge_serving_state: "not_serving" | "serving" | "pending_deactivation" | "deactivated"
      knowledge_job_operation: "index_revision" | "delete_document"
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
      agent_attachment_state: ["uploading", "validating", "processing", "ready", "attached_to_form", "submitted", "rejected", "failed", "expired", "deleted"],
      agent_message_role: ["user", "assistant"],
      agent_message_status: ["committed", "failed"],
      agent_status: ["draft", "published"],
      agent_turn_status: ["running", "completed", "failed", "unknown"],
      connection_status: ["unknown", "healthy", "unhealthy"],
      institution_status: ["active", "inactive"],
      invitation_delivery_status: ["sending", "sent"],
      invitation_status: ["pending", "accepted", "expired", "revoked"],
      job_status: ["pending", "processing", "completed", "failed"],
      knowledge_batch_status: ["building", "validated", "active", "failed", "disabled"],
      mcp_auth_type: ["none", "bearer_token"],
      membership_status: ["active", "inactive"],
      platform_role: ["platform_admin"],
      processing_status: ["pending", "processing", "ready", "failed"],
      run_status: ["passed", "failed", "unknown", "confirmation_required"],
      run_target: ["draft", "active_version"],
      source_kind: ["file", "text", "url"],
      lightrag_document_state: ["pending", "processing", "processed", "serving", "deleting", "deleted", "failed"],
      knowledge_serving_state: ["not_serving", "serving", "pending_deactivation", "deactivated"],
      knowledge_job_operation: ["index_revision", "delete_document"],
    },
  },
} as const
