update public.agent_form_proposals
   set status = 'rejected'
 where status = 'pending';
