"""一次性脚本：把腾讯混元3D真实密钥写入 DB（ApiKeyConfig），并设为启用。
之后 root .env 改回占位，密钥由「系统设置→API密钥配置」统一管理，启用开关即生效。"""
import asyncio
from app.database import async_session_maker
from app.models.settings import ApiKeyConfig
from sqlalchemy import select

KEYS = {
    "HUNYUAN3D_SECRET_ID": "AKIDBKQwNnPPGuT2UlbJrCKFICuS4scM5hBW",
    "HUNYUAN3D_SECRET_KEY": "TvIVVJuLZbQ4WFm6FBwU1UpzvgIpDVhn",
}


async def main():
    async with async_session_maker() as session:
        for ck, val in KEYS.items():
            res = await session.execute(
                select(ApiKeyConfig).where(
                    ApiKeyConfig.category == "hunyuan3d",
                    ApiKeyConfig.config_key == ck,
                )
            )
            cfg = res.scalar_one_or_none()
            if not cfg:
                cfg = ApiKeyConfig(
                    category="hunyuan3d",
                    config_key=ck,
                    label="腾讯云 " + ck,
                    description=ck,
                    sort_order=1,
                )
                session.add(cfg)
            cfg.value = val
            cfg.is_active = True
            print(f"set {ck} active=True")
        await session.commit()
        print("DONE: DB keys set.")


if __name__ == "__main__":
    asyncio.run(main())
