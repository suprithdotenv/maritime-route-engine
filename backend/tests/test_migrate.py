from sqlalchemy import create_engine, inspect, text

from platform_api.migrate import main


def test_migrates_and_an_older_image_starts_on_a_newer_schema(tmp_path):
    url = f"sqlite:///{tmp_path}/m.db"
    main(url)
    with create_engine(url).begin() as c:
        assert "magnitude" in {x["name"] for x in inspect(c).get_columns("alerts")}
        c.execute(text("UPDATE alembic_version SET version_num = '9999'"))
    main(url)
