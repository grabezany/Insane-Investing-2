create table profiles(
  id uuid primary key references auth.users on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  cash bigint not null default 1000000 check (cash >= 0), -- cents
  last_daily date
);
create unique index on profiles (lower(username));

create table companies(
  ticker text primary key check (ticker ~ '^[A-Z]{2,6}$'),
  name text not null,
  description text not null check (length(description) <= 200),
  sector text not null,
  base float8 not null check (base > 0),
  price float8 not null check (price > 0),
  vol real not null,
  shares int not null check (shares > 0),
  creator uuid references profiles on delete set null
);
create unique index on companies (lower(name));
create index on companies (creator);

create table holdings(
  user_id uuid references profiles on delete cascade,
  ticker text references companies,
  qty int not null check (qty > 0),
  cost bigint not null, -- total cents paid; average = cost/qty
  primary key (user_id, ticker)
);
create index on holdings (ticker);

create table requests( -- blocks duplicate trades
  user_id uuid references profiles on delete cascade,
  id uuid, at timestamptz not null default now(),
  primary key (user_id, id)
);

create table market(
  id int primary key check (id = 1),
  ticked_at timestamptz not null default now(),
  event text, sector text, drift real, ends_at timestamptz
);
insert into market(id) values (1);

insert into companies(ticker,name,description,sector,base,price,vol,shares) values
('APEX','Apex Systems','Cloud computers for everyone.','Tech',120,120,0.004,1000000),
('NOVA','Nova Orbital','Cheap rides to orbit.','Space',45,45,0.009,1000000),
('ZENT','Zent Energy','Grid batteries and solar.','Energy',80,80,0.003,1000000),
('VORTEX','Vortex Games','Makes very addictive games.','Media',22,22,0.012,1000000),
('GLXY','Galaxy Foods','Snacks sold on two planets.','Food',60,60,0.002,1000000);

-- New sign-up creates a profile; a taken username rejects the sign-up
create function new_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, username) values (new.id, new.raw_user_meta_data->>'username');
  return new;
end $$;
create trigger on_signup after insert on auth.users for each row execute function new_profile();

-- RLS on with no policies: browsers cannot touch tables; only the server can
alter table profiles enable row level security;
alter table companies enable row level security;
alter table holdings enable row level security;
alter table requests enable row level security;
alter table market enable row level security;
