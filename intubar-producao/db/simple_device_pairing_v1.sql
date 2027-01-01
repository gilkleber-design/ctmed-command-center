-- Isolated, expiring capability-based device pairing. No modification of existing Studio tables.
create schema if not exists intubar_simple_link;
revoke all on schema intubar_simple_link from public, anon, authenticated;
grant usage on schema intubar_simple_link to anon, authenticated;

create table intubar_simple_link.rooms (
 id uuid primary key, owner_id uuid not null, expires_at timestamptz not null,
 last_seen timestamptz not null default now(), closed_at timestamptz, state jsonb not null default '{}'::jsonb
);
create table intubar_simple_link.devices (
 room_id uuid not null references intubar_simple_link.rooms(id) on delete cascade,
 role text not null check(role in ('slides','prompter','remote')),
 code_hash bytea not null, code_expires timestamptz not null,
 token_hash bytea, claimed_at timestamptz, last_seen timestamptz,
 primary key(room_id,role)
);
create table intubar_simple_link.commands (
 room_id uuid not null references intubar_simple_link.rooms(id) on delete cascade,
 id uuid not null, data jsonb not null, created_at timestamptz not null default now(), result boolean,
 primary key(room_id,id)
);
alter table intubar_simple_link.rooms enable row level security;
alter table intubar_simple_link.devices enable row level security;
alter table intubar_simple_link.commands enable row level security;
revoke all on all tables in schema intubar_simple_link from public, anon, authenticated;

create function intubar_simple_link.host(p_action text,p_room uuid,p_role text,p_token text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r intubar_simple_link.rooms%rowtype; uid uuid:=auth.uid(); t timestamptz:=clock_timestamp(); res jsonb; a jsonb;
begin
 if uid is null or coalesce(public.live_editorial_role(),'') not in ('gil','diego') then raise exception 'Acesso não autorizado' using errcode='42501'; end if;
 if p_action='open' then
   -- Remove expired ephemeral rooms only; existing production data is not touched.
   delete from intubar_simple_link.rooms where expires_at<t-interval '1 day';
   insert into intubar_simple_link.rooms(id,owner_id,expires_at) values(p_room,uid,t+interval '8 hours') on conflict(id) do nothing;
 end if;
 select * into r from intubar_simple_link.rooms where id=p_room and owner_id=uid and expires_at>t and closed_at is null;
 if not found then return jsonb_build_object('ok',false,'error','Sessão encerrada ou expirada'); end if;
 if p_action='open' then return jsonb_build_object('ok',true,'expires_at',r.expires_at); end if;
 if p_action='issue' then
   if p_role not in ('slides','prompter','remote') or p_role is null or coalesce(p_token,'') !~ '^[0-9a-f]{64}$' then raise exception 'Pareamento inválido'; end if;
   insert into intubar_simple_link.devices(room_id,role,code_hash,code_expires) values(p_room,p_role,sha256(convert_to(p_token,'UTF8')),t+interval '5 minutes')
   on conflict(room_id,role) do update set code_hash=excluded.code_hash,code_expires=excluded.code_expires,token_hash=null,claimed_at=null,last_seen=null;
   if p_role='remote' then update intubar_simple_link.commands set result=false where room_id=p_room and result is null; end if;
   return jsonb_build_object('ok',true,'expires_at',t+interval '5 minutes');
 elsif p_action='revoke' then
   delete from intubar_simple_link.devices where room_id=p_room and role=p_role;
   if p_role='remote' then update intubar_simple_link.commands set result=false where room_id=p_room and result is null; end if;
   return jsonb_build_object('ok',true);
 elsif p_action='close' then
   update intubar_simple_link.rooms set closed_at=t,state='{}'::jsonb where id=p_room and owner_id=uid;
   delete from intubar_simple_link.devices where room_id=p_room;
   return jsonb_build_object('ok',true);
 elsif p_action='tick' then
   if jsonb_typeof(p_payload->'state') is distinct from 'object' or pg_column_size(p_payload)>140000 then raise exception 'Estado inválido'; end if;
   update intubar_simple_link.rooms set state=p_payload->'state',last_seen=t where id=p_room and owner_id=uid and closed_at is null;
   if jsonb_typeof(p_payload->'acks')='array' then
     for a in select value from jsonb_array_elements(p_payload->'acks') limit 100 loop
       if coalesce(a->>'id','') ~ '^[0-9a-fA-F-]{36}$' and jsonb_typeof(a->'ok')='boolean' then
         update intubar_simple_link.commands set result=(a->>'ok')::boolean where room_id=p_room and id=(a->>'id')::uuid and result is null;
       end if;
     end loop;
   end if;
   update intubar_simple_link.commands set result=false where room_id=p_room and result is null and created_at<t-interval '15 seconds';
   select coalesce(jsonb_agg(jsonb_build_object('role',d.role,'claimed',d.token_hash is not null,'online',coalesce(d.last_seen>t-interval '7 seconds',false),'code_expires',d.code_expires)), '[]'::jsonb) into res from intubar_simple_link.devices d where d.room_id=p_room;
   return jsonb_build_object('ok',true,'expires_at',r.expires_at,'devices',res,'commands',coalesce((select jsonb_agg(c.data||jsonb_build_object('id',c.id) order by c.created_at) from intubar_simple_link.commands c where c.room_id=p_room and c.result is null and c.created_at>=t-interval '15 seconds'),'[]'::jsonb));
 else raise exception 'Ação inválida';
 end if;
end $$;

create function intubar_simple_link.guest(p_action text,p_room uuid,p_role text,p_token text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r intubar_simple_link.rooms%rowtype; d intubar_simple_link.devices%rowtype; t timestamptz:=clock_timestamp(); h bytea;
 st jsonb; cmd text; cid uuid; v text; ack jsonb;
begin
 if p_role is null or p_role not in ('slides','prompter','remote') or coalesce(p_token,'') !~ '^[0-9a-f]{64}$' or pg_column_size(p_payload)>5000 then return jsonb_build_object('ok',false,'error','Pareamento inválido'); end if;
 h:=sha256(convert_to(p_token,'UTF8'));
 select * into r from intubar_simple_link.rooms where id=p_room and expires_at>t and closed_at is null;
 if not found then return jsonb_build_object('ok',false,'error','Pareamento encerrado ou expirado'); end if;
 if p_action='claim' then
   select * into d from intubar_simple_link.devices where room_id=p_room and role=p_role for update;
   if not found or d.code_expires<t or coalesce(p_payload->>'code','') !~ '^[0-9a-f]{64}$' or d.code_hash<>sha256(convert_to(p_payload->>'code','UTF8')) or (d.token_hash is not null and d.token_hash<>h) then return jsonb_build_object('ok',false,'error','QR expirado ou já utilizado. Gere outro no Mac.'); end if;
   update intubar_simple_link.devices set token_hash=h,claimed_at=coalesce(claimed_at,t),last_seen=t where room_id=p_room and role=p_role;
   return jsonb_build_object('ok',true,'expires_at',r.expires_at);
 end if;
 select * into d from intubar_simple_link.devices where room_id=p_room and role=p_role and token_hash=h;
 if not found then return jsonb_build_object('ok',false,'error','Pareamento revogado. Leia um novo QR Code.'); end if;
 -- A revoked/replaced grant cannot update its successor.
 update intubar_simple_link.devices set last_seen=t where room_id=p_room and role=p_role and token_hash=h and (last_seen is null or last_seen<t-interval '2 seconds');
 st:=r.state;
 if p_action='poll' then
   if p_role='remote' and coalesce(p_payload->>'command_id','') ~ '^[0-9a-fA-F-]{36}$' then
     select jsonb_build_object('id',c.id,'result',c.result) into ack from intubar_simple_link.commands c where c.room_id=p_room and c.id=(p_payload->>'command_id')::uuid;
   end if;
   -- Role-specific serialization: guests cannot obtain other device payloads.
   return jsonb_build_object('ok',true,'online',r.last_seen>t-interval '8 seconds','expires_at',r.expires_at,'state',jsonb_build_object('base',st->'base','content',st->p_role),'ack',ack);
 elsif p_action='command' then
   if p_role<>'remote' or r.last_seen<t-interval '8 seconds' then return jsonb_build_object('ok',false,'error','Controle desconectado do Mac'); end if;
   cmd:=p_payload->>'cmd'; v:=p_payload->>'version';
   if cmd is null or cmd not in ('next','prev','repeat','good','prompter_toggle','prompter_reset','prompter_faster','prompter_slower') or coalesce(p_payload->>'id','') !~ '^[0-9a-fA-F-]{36}$' or coalesce(v,'') !~ '^[0-9]{1,12}$' or p_payload->>'controller_id' is distinct from st->'base'->>'controller_id' or v is distinct from st->'base'->>'version' then return jsonb_build_object('ok',false,'error','Estado alterado. Confira e tente novamente.'); end if;
   cid:=(p_payload->>'id')::uuid;
   -- Serialize commands by the remote grant; only one outstanding command.
   perform 1 from intubar_simple_link.devices where room_id=p_room and role='remote' and token_hash=h for update;
   if not found then return jsonb_build_object('ok',false,'error','Pareamento revogado'); end if;
   if exists(select 1 from intubar_simple_link.commands where room_id=p_room and id=cid) then return jsonb_build_object('ok',true); end if;
   if exists(select 1 from intubar_simple_link.commands where room_id=p_room and result is null and created_at>t-interval '15 seconds') then return jsonb_build_object('ok',false,'error','Aguarde a confirmação do comando anterior'); end if;
   insert into intubar_simple_link.commands(room_id,id,data) values(p_room,cid,jsonb_build_object('cmd',cmd,'controller_id',p_payload->>'controller_id','version',v::bigint));
   return jsonb_build_object('ok',true);
 else return jsonb_build_object('ok',false,'error','Ação inválida');
 end if;
end $$;

-- The public RPCs are SECURITY INVOKER; private capability functions perform all authorization.
create function public.intubar_simple_host_v1(p_action text,p_room uuid,p_role text,p_token text,p_payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select intubar_simple_link.host(p_action,p_room,p_role,p_token,p_payload) $$;
create function public.intubar_simple_guest_v1(p_action text,p_room uuid,p_role text,p_token text,p_payload jsonb)
returns jsonb language sql security invoker set search_path='' as $$ select intubar_simple_link.guest(p_action,p_room,p_role,p_token,p_payload) $$;
revoke all on function intubar_simple_link.host(text,uuid,text,text,jsonb), intubar_simple_link.guest(text,uuid,text,text,jsonb), public.intubar_simple_host_v1(text,uuid,text,text,jsonb), public.intubar_simple_guest_v1(text,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function intubar_simple_link.host(text,uuid,text,text,jsonb), public.intubar_simple_host_v1(text,uuid,text,text,jsonb) to authenticated;
grant execute on function intubar_simple_link.guest(text,uuid,text,text,jsonb), public.intubar_simple_guest_v1(text,uuid,text,text,jsonb) to anon,authenticated;
