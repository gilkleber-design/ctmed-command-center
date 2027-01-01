-- Additive: manual slide pairing and one JPEG preview per active room.
alter table intubar_simple_link.rooms add column if not exists legacy_slide_key text;
alter table intubar_simple_link.rooms add column if not exists legacy_slide_jpeg text;

create or replace function intubar_simple_link.slide_claim(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c text; h bytea; v_room uuid; v_token text; t timestamptz:=clock_timestamp();
begin
 c:=upper(regexp_replace(coalesce(p_code,''),'[[:space:]-]','','g'));
 if c !~ '^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{10}$' then
  return jsonb_build_object('ok',false,'error','Digite os 10 caracteres mostrados no Mac.');
 end if;
 h:=sha256(convert_to(encode(sha256(convert_to('ctmed-slide-code-v1:'||c,'UTF8')),'hex'),'UTF8'));
 begin
  select d.room_id into strict v_room from intubar_simple_link.devices d
  join intubar_simple_link.rooms r on r.id=d.room_id
  where d.role='slides' and d.code_hash=h and d.code_expires>t and d.token_hash is null
    and r.closed_at is null and r.expires_at>t for update of d;
 exception when no_data_found or too_many_rows then
  return jsonb_build_object('ok',false,'error','Código inválido, expirado ou já usado. Gere outro no Mac.');
 end;
 v_token:=encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex');
 update intubar_simple_link.devices set token_hash=sha256(convert_to(v_token,'UTF8')),claimed_at=t,last_seen=t
 where room_id=v_room and role='slides' and code_hash=h and token_hash is null and code_expires>t;
 if not found then return jsonb_build_object('ok',false,'error','Código indisponível. Gere outro no Mac.'); end if;
 return jsonb_build_object('ok',true,'room',v_room,'token',v_token);
end $$;

create or replace function intubar_simple_link.put_legacy_slide(p_room uuid,p_key text,p_jpeg text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid();
begin
 if uid is null or coalesce(public.live_editorial_role(),'') not in ('gil','diego') then raise exception 'Acesso não autorizado' using errcode='42501';end if;
 if p_key is null or length(p_key)>240 or p_jpeg is null or length(p_jpeg)>700000
 or p_jpeg !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' then raise exception 'Prévia inválida';end if;
 update intubar_simple_link.rooms set legacy_slide_key=p_key,legacy_slide_jpeg=p_jpeg
 where id=p_room and owner_id=uid and closed_at is null and expires_at>clock_timestamp();
 return jsonb_build_object('ok',found);
end $$;

create or replace function intubar_simple_link.poll_legacy_slide(p_room uuid,p_token text,p_have text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s jsonb; k text; j text;
begin
 s:=intubar_simple_link.guest('poll',p_room,'slides',p_token,'{}'::jsonb);
 if not coalesce((s->>'ok')::boolean,false) then return s;end if;
 k:=s->'state'->'content'->>'legacy_key';
 if k is not null and k is distinct from p_have then
  select r.legacy_slide_jpeg into j from intubar_simple_link.rooms r
  join intubar_simple_link.devices d on d.room_id=r.id
  where r.id=p_room and r.closed_at is null and r.expires_at>clock_timestamp()
    and d.role='slides' and d.token_hash=sha256(convert_to(p_token,'UTF8'))
    and r.legacy_slide_key=k;
 end if;
 -- Only return a new image when the client has not already received it.
 return s||jsonb_build_object('jpeg',j,'jpeg_key',case when j is not null then k else null end);
end $$;

create or replace function public.intubar_simple_slide_claim_v1(p_code text) returns jsonb
language sql set search_path='' as $$ select intubar_simple_link.slide_claim(p_code) $$;
create or replace function public.intubar_simple_put_legacy_slide_v1(p_room uuid,p_key text,p_jpeg text) returns jsonb
language sql set search_path='' as $$ select intubar_simple_link.put_legacy_slide(p_room,p_key,p_jpeg) $$;
create or replace function public.intubar_simple_poll_legacy_slide_v1(p_room uuid,p_token text,p_have text) returns jsonb
language sql set search_path='' as $$ select intubar_simple_link.poll_legacy_slide(p_room,p_token,p_have) $$;

revoke all on function intubar_simple_link.slide_claim(text),intubar_simple_link.poll_legacy_slide(uuid,text,text),intubar_simple_link.put_legacy_slide(uuid,text,text) from public,anon,authenticated;
revoke all on function public.intubar_simple_slide_claim_v1(text),public.intubar_simple_poll_legacy_slide_v1(uuid,text,text),public.intubar_simple_put_legacy_slide_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function intubar_simple_link.slide_claim(text),intubar_simple_link.poll_legacy_slide(uuid,text,text),public.intubar_simple_slide_claim_v1(text),public.intubar_simple_poll_legacy_slide_v1(uuid,text,text) to anon,authenticated;
grant execute on function intubar_simple_link.put_legacy_slide(uuid,text,text),public.intubar_simple_put_legacy_slide_v1(uuid,text,text) to authenticated;
