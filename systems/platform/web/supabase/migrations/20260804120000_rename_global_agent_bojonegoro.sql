update public.agents
set name = 'Agen Bojonegoro',
    updated_at = now()
where id = '00000000-0000-4000-8000-000000000001'::uuid
  and name = 'Gemastik';
