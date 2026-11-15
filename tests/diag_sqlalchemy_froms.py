import sqlalchemy
print("SQLA", sqlalchemy.__version__)
from sqlalchemy import select, func
from sqlalchemy.orm import declarative_base, Mapped, mapped_column

B = declarative_base()

class M(B):
    __tablename__ = "m"
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column()

s = select(M)
print("has get_final_froms:", hasattr(s, "get_final_froms"))
fc = s.get_final_froms()[0]
print("fc type", type(fc))
print("has local_table:", hasattr(fc, "local_table"))
print("local_table:", fc.local_table)
print("has selected_columns:", hasattr(s, "selected_columns"))

# join case
s2 = select(M).join(M, M.id == M.id)
try:
    print("s2 froms:", s2.get_final_froms())
except Exception as e:
    print("s2 err", e)

# count case
sc = select(func.count()).select_from(M)
print("count froms:", sc.get_final_froms())
fcc = sc.get_final_froms()[0]
print("count fc local_table:", getattr(fcc, "local_table", None) or getattr(fcc, "__table__", None))
