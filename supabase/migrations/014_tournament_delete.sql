-- Delete only an unstarted fixture, preserving registrations, payments and teams.
create or replace function public.admin_apply(command jsonb) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.events;actor_role text;op text;data jsonb;item jsonb;sub jsonb;rid uuid;tid uuid;comp uuid;pid uuid;cat public.categories;before_value jsonb;current_state text;begin
 perform set_config('request.jwt.claim.sub',command->>'actor_id',true);
 select role into actor_role from public.admin_users where id=auth.uid();
 if actor_role is null then raise exception 'UNAUTHORIZED';end if;
 op:=command->>'type';data:=command->'data';
 if actor_role='scorer' and op not in ('match.update','results.apply') then raise exception 'FORBIDDEN';end if;
 select * into e from public.events where active for update;
 if e.version<>(command->>'version')::int then raise exception 'STALE_VERSION';end if;
 before_value:=public.admin_snapshot()-'audit';
 if op='event.create' then
   if actor_role<>'owner' or e.state<>'TORNEO_FINALIZADO' then raise exception 'FINALIZE_PREVIOUS_EVENT';end if;
   update public.events set active=false where id=e.id;
   insert into public.events(name,edition) values(data->>'name',data->>'edition') returning id into e.id;
 elsif op='event.update' then
   current_state:=data->>'state';
   if current_state<>e.state and array_position(array['BORRADOR','INSCRIPCIONES_ABIERTAS','PREPARACION_EQUIPOS','EQUIPOS_PUBLICADOS','TORNEO_CONFIGURADO','TORNEO_EN_CURSO','TORNEO_FINALIZADO'],current_state)<>array_position(array['BORRADOR','INSCRIPCIONES_ABIERTAS','PREPARACION_EQUIPOS','EQUIPOS_PUBLICADOS','TORNEO_CONFIGURADO','TORNEO_EN_CURSO','TORNEO_FINALIZADO'],e.state)+1 then raise exception 'INVALID_TRANSITION';end if;
   if current_state='EQUIPOS_PUBLICADOS' and not exists(select 1 from public.teams where event_id=e.id and published) then raise exception 'PUBLISH_TEAMS_FIRST';end if;
   if current_state='TORNEO_CONFIGURADO' and not exists(select 1 from public.tournament_plans where event_id=e.id and published) then raise exception 'PUBLISH_TOURNAMENT_FIRST';end if;
   if current_state='TORNEO_FINALIZADO' and exists(select 1 from public.matches where event_id=e.id and status<>'finished') then raise exception 'UNFINISHED_MATCHES';end if;
   update public.events set name=data->>'name',edition=data->>'edition',state=current_state,registration_open=(data->>'registration_open')::boolean,late_registration=(data->>'late_registration')::boolean,amount=(data->>'amount')::numeric,alias=data->>'alias',holder=data->>'holder',bank_account=data->>'bank_account',payment_instructions=data->>'payment_instructions',event_date=nullif(data->>'event_date','')::date where id=e.id;
 elsif op='payment.update' then
   rid:=(data->>'id')::uuid;
   if data->>'status' not in ('PENDIENTE_PAGO','PAGO_EN_REVISION','PAGO_CONFIRMADO','PAGO_RECHAZADO') then raise exception 'PAYMENT_STATUS';end if;
   if not exists(select 1 from public.registrations where id=rid and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if data->>'status'<>'PAGO_CONFIRMADO' then
     select to_jsonb(m) into item from public.team_members m where m.registration_id=rid;
     if item is not null then
       delete from public.team_members where registration_id=rid;
       update public.teams set version=version+1 where id=(item->>'team_id')::uuid;
       insert into public.audit_logs(event_id,actor_id,action,target_id,before_data,after_data) values(e.id,auth.uid(),'teams.auto.removed',rid::text,item,jsonb_build_object('payment_status',data->>'status','reason','payment_not_confirmed'));
     end if;
   end if;
   insert into public.payment_records(registration_id,previous_status,status,amount,actor_id) select id,payment_status,data->>'status',e.amount,auth.uid() from public.registrations where id=rid and event_id=e.id;
   if not found then raise exception 'NOT_FOUND';end if;
   update public.registrations set payment_status=data->>'status',version=version+1 where id=rid and event_id=e.id;
 elsif op='player.create' then
   select * into cat from public.categories where id=(data->>'category_id')::uuid;
   if cat.id is null or (data->>'age')::int not between cat.min_age and cat.max_age then raise exception 'CATEGORY_AGE';end if;
   insert into public.players(first_name,last_name,phone,identity_key) values(data->>'first_name',data->>'last_name',data->>'phone',lower(trim(data->>'first_name')||'|'||trim(data->>'last_name')||'|'||regexp_replace(data->>'phone','[^0-9]','','g'))) on conflict(identity_key) do update set identity_key=excluded.identity_key returning id into pid;
   insert into public.registrations(event_id,player_id,age,category_id,position_id,guardian_name,guardian_phone,guardian_consent,consent,public_consent) values(e.id,pid,(data->>'age')::int,cat.id,(data->>'position_id')::uuid,data->>'guardian_name',data->>'guardian_phone',coalesce((data->>'guardian_consent')::boolean,false),(data->>'consent')::boolean,(data->>'public_consent')::boolean) returning id into rid;
   insert into public.player_evaluations(registration_id,secondary_positions) values(rid,public.registration_secondary_positions(data));
 elsif op='player.onsite.create' then
   item:=data->'input';rid:=(data->>'registration_id')::uuid;comp:=(data->>'competition_id')::uuid;
   select * into cat from public.categories where id=(item->>'category_id')::uuid;
   if cat.id is null or (item->>'age')::int not between cat.min_age and cat.max_age then raise exception 'CATEGORY_AGE';end if;
   if not exists(select 1 from public.competitions where id=comp and event_id=e.id and cat.id=any(category_ids) and (item->>'age')::int between min_age and max_age) then raise exception 'INELIGIBLE_PLAYER';end if;
   insert into public.players(first_name,last_name,phone,identity_key) values(item->>'first_name',item->>'last_name',item->>'phone',lower(trim(item->>'first_name')||'|'||trim(item->>'last_name')||'|'||regexp_replace(item->>'phone','[^0-9]','','g'))) on conflict(identity_key) do update set identity_key=excluded.identity_key returning id into pid;
   insert into public.registrations(id,event_id,player_id,age,category_id,position_id,guardian_name,guardian_phone,guardian_consent,consent,public_consent,payment_status) values(rid,e.id,pid,(item->>'age')::int,cat.id,(item->>'position_id')::uuid,item->>'guardian_name',item->>'guardian_phone',coalesce((item->>'guardian_consent')::boolean,false),(item->>'consent')::boolean,(item->>'public_consent')::boolean,case when (data->>'payment_confirmed')::boolean then 'PAGO_CONFIRMADO' else 'PENDIENTE_PAGO' end);
   insert into public.player_evaluations(registration_id,level,notes,updated_by,secondary_positions) values(rid,nullif(data->>'level',''),'Alta presencial desde el panel de equipos.',auth.uid(),public.registration_secondary_positions(item));
   if (data->>'payment_confirmed')::boolean then insert into public.payment_records(registration_id,previous_status,status,amount,actor_id) values(rid,'PENDIENTE_PAGO','PAGO_CONFIRMADO',e.amount,auth.uid());end if;
   tid:=nullif(data->>'team_id','')::uuid;
   if tid is not null then
     if not (data->>'payment_confirmed')::boolean then raise exception 'PAYMENT_REQUIRED';end if;
     if not exists(select 1 from public.teams where id=tid and competition_id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
     if (select count(*) from public.team_members where team_id=tid)>=(select auto_team_capacity from public.competitions where id=comp) then raise exception 'TEAM_CAPACITY';end if;
     insert into public.team_members(team_id,registration_id,substitute,locked) values(tid,rid,(select count(*)>=7 from public.team_members where team_id=tid),true);
   end if;
 elsif op='player.details' then
   rid:=(data->>'id')::uuid;item:=data->'input';
   if not exists(select 1 from public.registrations where id=rid and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   select * into cat from public.categories where id=(item->>'category_id')::uuid;
   if cat.id is null or (item->>'age')::int not between cat.min_age and cat.max_age then raise exception 'CATEGORY_AGE';end if;
   update public.players set first_name=item->>'first_name',last_name=item->>'last_name',phone=item->>'phone',identity_key=lower(trim(item->>'first_name')||'|'||trim(item->>'last_name')||'|'||regexp_replace(item->>'phone','[^0-9]','','g')) where id=(select player_id from public.registrations where id=rid);
   update public.registrations set age=(item->>'age')::int,category_id=cat.id,position_id=(item->>'position_id')::uuid,guardian_name=item->>'guardian_name',guardian_phone=item->>'guardian_phone',guardian_consent=coalesce((item->>'guardian_consent')::boolean,false),public_consent=(item->>'public_consent')::boolean,consent=(item->>'consent')::boolean,version=version+1 where id=rid;
   if item ? 'secondary_position' then
    insert into public.player_evaluations(registration_id,secondary_positions) values(rid,public.registration_secondary_positions(item)) on conflict(registration_id) do update set secondary_positions=excluded.secondary_positions;
   end if;
 elsif op='player.update' then
   rid:=(data->>'id')::uuid;
   if not exists(select 1 from public.registrations where id=rid and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if not (data->>'active')::boolean and exists(select 1 from public.team_members where registration_id=rid) then raise exception 'REMOVE_FROM_TEAM_FIRST';end if;
   update public.registrations set active=(data->>'active')::boolean,version=version+1 where id=rid;
   insert into public.player_evaluations(registration_id,level,notes,secondary_positions,available,assignment_locked,excluded,together_with,separate_from,updated_by)
   values(rid,nullif(data->>'level',''),data->>'notes',array(select jsonb_array_elements_text(data->'secondary_positions')),(data->>'available')::boolean,(data->>'assignment_locked')::boolean,(data->>'excluded')::boolean,array(select jsonb_array_elements_text(data->'together_with'))::uuid[],array(select jsonb_array_elements_text(data->'separate_from'))::uuid[],auth.uid())
   on conflict(registration_id) do update set level=excluded.level,notes=excluded.notes,secondary_positions=excluded.secondary_positions,available=excluded.available,assignment_locked=excluded.assignment_locked,excluded=excluded.excluded,together_with=excluded.together_with,separate_from=excluded.separate_from,updated_by=auth.uid(),updated_at=now();
 elsif op='competition.create' then
   if exists(select 1 from jsonb_array_elements_text(data->'category_ids') x where not exists(select 1 from public.categories where id=x::uuid)) then raise exception 'CATEGORY';end if;
   insert into public.competitions(event_id,name,category_ids,min_age,max_age,allow_mixed_ages,authorization_note) values(e.id,data->>'name',array(select jsonb_array_elements_text(data->'category_ids'))::uuid[],(data->>'min_age')::int,(data->>'max_age')::int,(data->>'allow_mixed_ages')::boolean,data->>'authorization_note');
 elsif op='competition.update' then
   comp:=(data->>'id')::uuid;
   if not exists(select 1 from public.competitions where id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if exists(select 1 from public.teams where competition_id=comp) then raise exception 'COMPETITION_HAS_TEAMS';end if;
   if exists(select 1 from jsonb_array_elements_text(data->'category_ids') x where not exists(select 1 from public.categories where id=x::uuid)) then raise exception 'CATEGORY';end if;
   update public.competitions set name=data->>'name',category_ids=array(select jsonb_array_elements_text(data->'category_ids'))::uuid[],min_age=(data->>'min_age')::int,max_age=(data->>'max_age')::int,allow_mixed_ages=(data->>'allow_mixed_ages')::boolean,authorization_note=data->>'authorization_note',version=version+1 where id=comp;
 elsif op='teams.automatic' then
   comp:=(data->>'competition_id')::uuid;
   update public.competitions set automatic_teams=(data->>'enabled')::boolean,auto_team_size=(data->>'team_size')::int,auto_team_capacity=(data->>'capacity')::int,version=version+1 where id=comp and event_id=e.id;
   if not found then raise exception 'NOT_FOUND';end if;
 elsif op='proposal.save' then
   comp:=(data->>'competition_id')::uuid;
   if not exists(select 1 from public.competitions where id=comp and event_id=e.id) then raise exception 'COMPETITION';end if;
   insert into public.team_generation_runs(event_id,competition_id,proposal,created_by) values(e.id,comp,data->'proposal',auth.uid());
 elsif op='teams.confirm' then
   comp:=(data->>'competition_id')::uuid;
   if exists(select 1 from public.teams where competition_id=comp) then raise exception 'TEAMS_ALREADY_EXIST';end if;
   if e.state in ('TORNEO_EN_CURSO','TORNEO_FINALIZADO') then raise exception 'TOURNAMENT_STARTED';end if;
   for item in select * from jsonb_array_elements(data->'teams') loop
     insert into public.teams(event_id,competition_id,name) values(e.id,comp,item->>'name') returning id into tid;
     for sub in select * from jsonb_array_elements(item->'playerIds') loop
       rid:=(sub#>>'{}')::uuid;
       if not exists(select 1 from public.registrations r join public.competitions c on c.id=comp and c.event_id=e.id where r.id=rid and r.event_id=e.id and r.active and r.payment_status='PAGO_CONFIRMADO' and r.category_id=any(c.category_ids) and r.age between c.min_age and c.max_age) then raise exception 'INELIGIBLE_PLAYER';end if;
       insert into public.team_members(team_id,registration_id) values(tid,rid);
     end loop;
   end loop;
 elsif op='team.update' then
   update public.teams set name=data->>'name',color=data->>'color',version=version+1 where id=(data->>'id')::uuid and event_id=e.id;
   if not found then raise exception 'NOT_FOUND';end if;
 elsif op='member.swap' then
   rid:=(data->>'first_id')::uuid;pid:=(data->>'second_id')::uuid;
   select to_jsonb(m) into item from public.team_members m join public.teams t on t.id=m.team_id and t.event_id=e.id where m.registration_id=rid;
   select to_jsonb(m) into sub from public.team_members m join public.teams t on t.id=m.team_id and t.event_id=e.id where m.registration_id=pid;
   if item is null or sub is null or item->>'team_id'=sub->>'team_id' then raise exception 'INVALID_SWAP';end if;
   if ((item->>'locked')::boolean or (sub->>'locked')::boolean or exists(select 1 from public.player_evaluations where registration_id in (rid,pid) and assignment_locked)) and not (data->>'override_lock')::boolean then raise exception 'ASSIGNMENT_LOCKED';end if;
   delete from public.team_members where registration_id in (rid,pid);
   insert into public.team_members(team_id,registration_id,substitute,locked) values((sub->>'team_id')::uuid,rid,(item->>'substitute')::boolean,(item->>'locked')::boolean),((item->>'team_id')::uuid,pid,(sub->>'substitute')::boolean,(sub->>'locked')::boolean);
 elsif op='member.move' then
   rid:=(data->>'registration_id')::uuid;tid:=nullif(data->>'team_id','')::uuid;
   if exists(select 1 from public.team_members m join public.teams t on t.id=m.team_id where m.registration_id=rid and t.event_id=e.id and (m.locked or exists(select 1 from public.player_evaluations where registration_id=rid and assignment_locked))) and not coalesce((data->>'override_lock')::boolean,false) then raise exception 'ASSIGNMENT_LOCKED';end if;
   if tid is not null and not exists(select 1 from public.teams t join public.competitions c on c.id=t.competition_id join public.registrations r on r.id=rid where t.id=tid and t.event_id=e.id and r.event_id=e.id and r.active and r.payment_status='PAGO_CONFIRMADO' and r.category_id=any(c.category_ids) and r.age between c.min_age and c.max_age) then raise exception 'INELIGIBLE_PLAYER';end if;
   if tid is not null and (select count(*) from public.team_members where team_id=tid and registration_id<>rid)>=(select c.auto_team_capacity from public.teams t join public.competitions c on c.id=t.competition_id where t.id=tid) then raise exception 'TEAM_CAPACITY';end if;
   if not exists(select 1 from public.registrations where id=rid and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   delete from public.team_members where registration_id=rid;
   if tid is not null then
     if coalesce((data->>'captain')::boolean,false) then update public.team_members set captain=false where team_id=tid;end if;
     insert into public.team_members(team_id,registration_id,captain,substitute,locked) values(tid,rid,coalesce((data->>'captain')::boolean,false),coalesce((data->>'substitute')::boolean,false),coalesce((data->>'locked')::boolean,false));
   end if;
 elsif op='teams.publish' then
   update public.teams set published=true,version=version+1 where event_id=e.id and competition_id=(data->>'competition_id')::uuid;
 elsif op='tournament.delete' then
   comp:=(data->>'competition_id')::uuid;
   if data->>'confirmation' is distinct from 'ELIMINAR' then raise exception 'CONFIRM_DELETE_TOURNAMENT';end if;
   if not exists(select 1 from public.competitions where id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if not exists(select 1 from public.tournament_plans where competition_id=comp and event_id=e.id) and not exists(select 1 from public.matches where competition_id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if e.state in ('TORNEO_EN_CURSO','TORNEO_FINALIZADO') or exists(select 1 from public.matches where competition_id=comp and (status<>'scheduled' or home_score is not null or away_score is not null)) then raise exception 'TOURNAMENT_STARTED';end if;
   delete from public.matches where competition_id=comp and event_id=e.id;
   delete from public.tournament_plans where competition_id=comp and event_id=e.id;
   if e.state='TORNEO_CONFIGURADO' and not exists(select 1 from public.tournament_plans where event_id=e.id and published) then
     update public.events set state=case when exists(select 1 from public.teams where event_id=e.id and published) then 'EQUIPOS_PUBLICADOS' else 'PREPARACION_EQUIPOS' end where id=e.id;
   end if;
 elsif op='tournament.save' then
   comp:=(data->>'competition_id')::uuid;
   if e.state in ('TORNEO_EN_CURSO','TORNEO_FINALIZADO') or exists(select 1 from public.matches where competition_id=comp and status<>'scheduled') then raise exception 'TOURNAMENT_STARTED';end if;
   insert into public.tournament_plans(competition_id,event_id,plan) values(comp,e.id,data->'plan') on conflict(competition_id) do update set plan=excluded.plan,published=false,version=tournament_plans.version+1;
   delete from public.matches where competition_id=comp;
   for item in select * from jsonb_array_elements(data->'plan'->'matches') loop
     insert into public.matches(id,event_id,competition_id,number,phase,group_name,round,home_id,away_id,home_source,away_source,starts_at,court,duration)
     values(item->>'id',e.id,comp,(item->>'number')::int,item->>'phase',item->>'group_name',(item->>'round')::int,nullif(item->>'home_id','')::uuid,nullif(item->>'away_id','')::uuid,item->>'home_source',item->>'away_source',(item->>'starts_at')::timestamptz,(item->>'court')::int,(item->>'duration')::int);
   end loop;
 elsif op='tournament.publish' then
   comp:=(data->>'competition_id')::uuid;
   if exists(select 1 from public.teams where competition_id=comp and not published) then raise exception 'PUBLISH_TEAMS_FIRST';end if;
   update public.tournament_plans set published=true,version=version+1 where competition_id=comp and event_id=e.id;
   update public.matches set published=true,version=version+1 where competition_id=comp and event_id=e.id;
 elsif op='cups.save' then
   comp:=(data->>'competition_id')::uuid;
   if e.state='TORNEO_FINALIZADO' then raise exception 'TOURNAMENT_STARTED';end if;
   if not exists(select 1 from public.tournament_plans where competition_id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
   if coalesce((select (plan->'settings'->>'manualCups')::boolean from public.tournament_plans where competition_id=comp),false) then
     if data->>'phase' is null and exists(select 1 from public.matches where competition_id=comp and phase<>'group') then raise exception 'CUP_ALREADY_OPEN';end if;
     if exists(select 1 from public.matches where competition_id=comp and phase=data->>'phase') then raise exception 'CUP_ALREADY_OPEN';end if;
   else
     if exists(select 1 from public.matches where competition_id=comp and phase<>'group' and (status<>'scheduled' or home_score is not null or away_score is not null)) then raise exception 'CUP_ALREADY_STARTED';end if;
     delete from public.matches where competition_id=comp and phase<>'group';
   end if;
   if data->>'phase' is not null then
     if e.state<>'TORNEO_EN_CURSO' or not exists(select 1 from public.matches where competition_id=comp and phase='group') or exists(select 1 from public.matches where competition_id=comp and phase='group' and status<>'finished') then raise exception 'FINISH_GROUPS_FIRST';end if;
     for item in select * from jsonb_array_elements(data->'plan'->'matches') where value->>'phase'=data->>'phase' loop
       insert into public.matches(id,event_id,competition_id,number,phase,group_name,round,home_id,away_id,home_source,away_source,starts_at,court,duration,published)
       values(item->>'id',e.id,comp,(item->>'number')::int,item->>'phase',null,(item->>'round')::int,nullif(item->>'home_id','')::uuid,nullif(item->>'away_id','')::uuid,item->>'home_source',item->>'away_source',(item->>'starts_at')::timestamptz,(item->>'court')::int,(item->>'duration')::int,(select published from public.tournament_plans where competition_id=comp));
     end loop;
   end if;
   update public.tournament_plans set plan=data->'plan',version=version+1 where competition_id=comp and event_id=e.id;
 elsif op='results.apply' then
   for item in select * from jsonb_array_elements(data->'matches') loop
     update public.matches set home_id=nullif(item->>'home_id','')::uuid,away_id=nullif(item->>'away_id','')::uuid,home_score=(item->>'home_score')::int,away_score=(item->>'away_score')::int,winner_id=nullif(item->>'winner_id','')::uuid,status=item->>'status',version=version+1 where id=item->>'id' and event_id=e.id;
   end loop;
 elsif op='match.update' then
   update public.matches set starts_at=(data->>'starts_at')::timestamptz,court=(data->>'court')::int,status=data->>'status',version=version+1 where id=data->>'id' and event_id=e.id;
   if not found then raise exception 'NOT_FOUND';end if;
 elsif op='category.update' then
   update public.categories set min_age=(data->>'min_age')::int,max_age=(data->>'max_age')::int where id=(data->>'id')::uuid;
 else raise exception 'UNKNOWN_COMMAND';end if;
 -- The server computes this plan from the same version of the event. Apply the
 -- registration change and its roster update under this single transaction lock.
 if command->'automatic_teams' is not null and command->'automatic_teams'<>'null'::jsonb then
   comp:=(command->'automatic_teams'->>'competition_id')::uuid;
   if not exists(select 1 from public.competitions where id=comp and event_id=e.id and automatic_teams) then raise exception 'AUTOMATIC_TEAMS_DISABLED';end if;
   if command->'automatic_teams'->>'mode'='rebalance' then
     if exists(select 1 from public.teams where competition_id=comp and published) or exists(select 1 from public.matches where competition_id=comp) or e.state in ('TORNEO_CONFIGURADO','TORNEO_EN_CURSO','TORNEO_FINALIZADO') then raise exception 'ROSTERS_FROZEN';end if;
     if exists(select 1 from public.teams t where t.competition_id=comp and not exists(select 1 from jsonb_array_elements(command->'automatic_teams'->'teams') x where (x->>'id')::uuid=t.id)) then raise exception 'MISSING_EXISTING_TEAM';end if;
     delete from public.team_members where team_id in (select id from public.teams where competition_id=comp);
   elsif command->'automatic_teams'->>'mode'<>'append' then raise exception 'INVALID_AUTO_PLAN';end if;
   for item in select * from jsonb_array_elements(command->'automatic_teams'->'teams') loop
     tid:=(item->>'id')::uuid;
     if coalesce((item->>'is_new')::boolean,false) then
       if command->'automatic_teams'->>'mode'<>'rebalance' then raise exception 'ROSTERS_FROZEN';end if;
       insert into public.teams(id,event_id,competition_id,name) values(tid,e.id,comp,item->>'name');
     elsif not exists(select 1 from public.teams where id=tid and competition_id=comp and event_id=e.id) then raise exception 'NOT_FOUND';end if;
     for sub in select * from jsonb_array_elements(item->'members') loop
       rid:=(sub->>'registration_id')::uuid;
       if not exists(select 1 from public.registrations r join public.competitions c on c.id=comp left join public.player_evaluations v on v.registration_id=r.id where r.id=rid and r.event_id=e.id and r.active and r.payment_status='PAGO_CONFIRMADO' and r.category_id=any(c.category_ids) and r.age between c.min_age and c.max_age and coalesce(v.available,true) and not coalesce(v.excluded,false)) then raise exception 'INELIGIBLE_PLAYER';end if;
       insert into public.team_members(team_id,registration_id,captain,substitute,locked) values(tid,rid,coalesce((sub->>'captain')::boolean,false),coalesce((sub->>'substitute')::boolean,false),coalesce((sub->>'locked')::boolean,false));
     end loop;
     if (select count(*) from public.team_members where team_id=tid)>(select auto_team_capacity from public.competitions where id=comp) then raise exception 'TEAM_CAPACITY';end if;
     update public.teams set version=version+1 where id=tid;
   end loop;
   insert into public.audit_logs(event_id,actor_id,action,target_id,after_data) values(e.id,auth.uid(),'teams.auto.updated',comp::text,command->'automatic_teams');
 end if;
 update public.events set version=version+1 where id=e.id;
 insert into public.audit_logs(event_id,actor_id,action,target_id,before_data,after_data) values(e.id,auth.uid(),op,coalesce(data->>'id',data->>'competition_id'),before_value,command->'data');
 return jsonb_build_object('success',true);
end$$;
