-- Close pending legacy suggestions without changing any form draft values.
update public.agent_form_proposals
   set status = 'rejected'
 where status = 'pending';
