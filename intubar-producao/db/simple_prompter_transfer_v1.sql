-- Deliver the full script once, separate from frequent scene/command polling.
alter table intubar_simple_link.rooms add column prompter_script jsonb;
create function intubar_simple_link.put_script(p_room uuid,p_script jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null or coalesce(public.live_editorial_role(),'') not in ('gil','diego') then raise exception 'Acesso não autorizado' using errcode='42501';end if;
 if jsonb_typeof(p_script) is distinct from 'object' or pg_column_size(p_script)>524288
    or jsonb_typeof(p_script->'title') is distinct from 'string'
    or jsonb_typeof(p_script->'marked') is distinct from 'string'
    or jsonb_typeof(p_script->'clean') is distinct from 'string' then raise exception 'Roteiro inválido';end if;
 update intubar_simple_link.rooms set prompter_script=p_script
 where id=p_room and owner_id=uid and closed_at is null and expires_at>clock_timestamp();
 if not found then return jsonb_build_object('ok',false,'error','Sessão encerrada ou expirada');end if;
 return jsonb_build_object('ok',true);
end $$;
create function intubar_simple_link.get_script(p_room uuid,p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s jsonb;
begin
 if coalesce(p_token,'') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok',false,'error','Pareamento inválido');end if;
 select r.prompter_script into s
 from intubar_simple_link.rooms r join intubar_simple_link.devices d on d.room_id=r.id
 where r.id=p_room and r.closed_at is null and r.expires_at>clock_timestamp()
   and d.role='prompter' and d.token_hash=sha256(convert_to(p_token,'UTF8'));
 if not found then return jsonb_build_object('ok',false,'error','Pareamento do teleprompter inválido ou revogado');end if;
 if s is null then return jsonb_build_object('ok',false,'error','Roteiro ainda não enviado pelo Mac');end if;
 return jsonb_build_object('ok',true,'script',s);
end $$;
create function public.intubar_simple_put_script_v1(p_room uuid,p_script jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select intubar_simple_link.put_script(p_room,p_script) $$;
create function public.intubar_simple_get_script_v1(p_room uuid,p_token text)
returns jsonb language sql security invoker set search_path='' as $$ select intubar_simple_link.get_script(p_room,p_token) $$;
revoke all on function intubar_simple_link.put_script(uuid,jsonb),public.intubar_simple_put_script_v1(uuid,jsonb),intubar_simple_link.get_script(uuid,text),public.intubar_simple_get_script_v1(uuid,text) from public,anon,authenticated;
grant execute on function intubar_simple_link.put_script(uuid,jsonb),public.intubar_simple_put_script_v1(uuid,jsonb) to authenticated;
grant execute on function intubar_simple_link.get_script(uuid,text),public.intubar_simple_get_script_v1(uuid,text) to anon,authenticated;
