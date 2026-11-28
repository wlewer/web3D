# -*- coding: utf-8 -*-
"""OpenSplat 训练后端同步的契约与安全回归。"""
import inspect
import io
import json
import os
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.api.v1.experimental import _is_opensplat_checkpoint
from app.api.v1.generation import _save_uploaded_masks, opensplat_generate


class _FakeMask:
    def __init__(self, filename: str, data: bytes):
        self.filename = filename
        self._data = data

    async def read(self) -> bytes:
        return self._data


def _png_bytes(color: int = 255) -> bytes:
    buf = io.BytesIO()
    Image.new('L', (4, 4), color).save(buf, format='PNG')
    return buf.getvalue()


def test_training_generation_signature_accepts_sync_fields():
    params = inspect.signature(opensplat_generate).parameters
    assert 'masks' in params
    assert 'auto_segment' in params
    assert 'matcher' in params


@pytest.mark.asyncio
async def test_uploaded_masks_are_keyed_by_image_name(tmp_path):
    image_paths = [tmp_path / '0.png', tmp_path / '1.png']
    masks_dir = tmp_path / 'masks'
    count = await _save_uploaded_masks(
        [
            _FakeMask('a.png', _png_bytes(255)),
            _FakeMask('b.png', _png_bytes(0)),
        ],
        image_paths,
        masks_dir,
    )
    assert count == 2
    assert (masks_dir / '0.png').is_file()
    assert (masks_dir / '1.png').is_file()
    assert not (masks_dir / 'a.png').exists()
    assert Image.open(masks_dir / '1.png').convert('L').getpixel((0, 0)) == 0


@pytest.mark.asyncio
async def test_uploaded_masks_count_mismatch_fails_closed(tmp_path):
    with pytest.raises(HTTPException) as exc:
        await _save_uploaded_masks(
            [_FakeMask('a.png', _png_bytes())],
            [tmp_path / '0.png', tmp_path / '1.png'],
            tmp_path / 'masks',
        )
    assert exc.value.status_code == 400
    assert '数量' in exc.value.detail


@pytest.mark.asyncio
async def test_invalid_uploaded_mask_fails_closed(tmp_path):
    with pytest.raises(HTTPException) as exc:
        await _save_uploaded_masks(
            [_FakeMask('bad.png', b'not-an-image')],
            [tmp_path / '0.png'],
            tmp_path / 'masks',
        )
    assert exc.value.status_code == 400
    assert 'bad.png' in exc.value.detail


def _touch_ply(root: Path, name: str) -> None:
    (root / name).write_bytes(b'ply\n')


def _write_meta(root: Path, stem: str, **fields) -> None:
    (root / f'{stem}.meta.json').write_text(json.dumps(fields), encoding='utf-8')


def test_checkpoint_requires_final_base_or_unfinished_meta(tmp_path):
    _touch_ply(tmp_path, 'opensplat_x.ply')
    _touch_ply(tmp_path, 'opensplat_x_700.ply')
    assert _is_opensplat_checkpoint(tmp_path / 'opensplat_x_700.ply', tmp_path) is True

    _touch_ply(tmp_path, 'opensplat_orphan_700.ply')
    _write_meta(tmp_path, 'opensplat_orphan_700', train_iters=7000)
    assert _is_opensplat_checkpoint(tmp_path / 'opensplat_orphan_700.ply', tmp_path) is True


def test_finished_or_early_stopped_products_are_not_hidden(tmp_path):
    _touch_ply(tmp_path, 'long_video_2fps_1500.ply')
    _write_meta(tmp_path, 'long_video_2fps_1500', train_iters=1500, final_step=1500)
    assert _is_opensplat_checkpoint(tmp_path / 'long_video_2fps_1500.ply', tmp_path) is False

    _touch_ply(tmp_path, 'opensplat_early_700.ply')
    _write_meta(tmp_path, 'opensplat_early_700', train_iters=7000, early_stopped=True)
    assert _is_opensplat_checkpoint(tmp_path / 'opensplat_early_700.ply', tmp_path) is False


def test_engine_source_exposes_training_sync_flags_when_vendor_present():
    root = Path(__file__).resolve().parents[2]
    script = root / 'vendors' / 'openSplat' / 'train_pipeline.py'
    if not script.is_file():
        pytest.skip('vendors/openSplat 不在当前工作树')
    src = script.read_text(encoding='utf-8', errors='ignore')
    for flag in ('--matcher', '--masks_dir', '--colmap_images_dir', '--train_images_dir'):
        assert flag in src
