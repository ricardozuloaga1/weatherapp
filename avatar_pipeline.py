"""Versioned rendering inputs and deterministic protection for the local pilot."""
from collections import deque
import hashlib
import io
import json
import math

from PIL import Image, ImageChops, ImageDraw, ImageFilter

RENDERER_VERSION = 'openai-gpt-image-1.5/clothing-v4'
POSE = 'front-standing-v1'
MODES = {'selfie': 'Direct selfie', 'avatar': 'Approved avatar', 'protected': 'Protected head'}
ITEMS = {
    'linen-shirt': {'category': 'top', 'color': 'ivory', 'material': 'linen', 'warmth': 'light'},
    'olive-trousers': {'category': 'bottom', 'color': 'olive', 'material': 'linen', 'warmth': 'light'},
    'white-sneakers': {'category': 'shoes', 'color': 'white'},
    'rain-shell': {'category': 'outer', 'color': 'olive', 'rain_protection': 'waterproof'},
    'charcoal-trousers': {'category': 'bottom', 'color': 'charcoal'},
    'rain-boots': {'category': 'shoes', 'color': 'dark', 'rain_protection': 'waterproof'},
    'long-coat': {'category': 'outer', 'color': 'charcoal', 'warmth': 'insulated'},
    'cream-knit': {'category': 'top', 'color': 'cream', 'warmth': 'warm'},
    'wool-trousers': {'category': 'bottom', 'material': 'wool', 'warmth': 'warm'},
    'winter-boots': {'category': 'shoes', 'color': 'dark', 'warmth': 'insulated'},
}
for item_id, item in ITEMS.items():
    item.update(id=item_id, version=1, provenance='generic suggestion', attributes_verified=False,
                image=None)
OUTFITS = {
    'sun': ['linen-shirt', 'olive-trousers', 'white-sneakers'],
    'rain': ['linen-shirt', 'charcoal-trousers', 'rain-shell', 'rain-boots'],
    'cold': ['cream-knit', 'wool-trousers', 'long-coat', 'winter-boots'],
}


def outfit_spec(scenario):
    return {'items': [ITEMS[item] for item in OUTFITS[scenario]], 'layering': OUTFITS[scenario]}


def cache_key(avatar_id, scenario, mode, quality, region_version=None):
    # Weather, city and timestamps deliberately do not participate in render identity.
    specification = {'avatar': avatar_id, 'outfit': outfit_spec(scenario), 'mode': mode,
                     'quality': quality, 'pose': POSE, 'renderer': RENDERER_VERSION, 'region_version': region_version}
    return hashlib.sha256(json.dumps(specification, sort_keys=True).encode()).hexdigest()


def valid_box(value):
    return (isinstance(value, list) and len(value) == 4
            and all(type(v) in (float, int) and math.isfinite(v) for v in value)
            and 0 <= value[0] <= .8 and 0 <= value[1] <= .6
            and .08 <= value[2] <= .5 and .08 <= value[3] <= .4
            and value[0] + value[2] <= 1 and value[1] + value[3] <= 1)


def png(image):
    output = io.BytesIO()
    image.save(output, format='PNG')
    return output.getvalue()


def head_masks(size, box):
    if not valid_box(box):
        raise ValueError('Invalid protected head region.')
    w, h = size
    x, y, bw, bh = box
    bounds = (round(x*w), round(y*h), round((x+bw)*w), round((y+bh)*h))
    core = Image.new('L', size, 0)
    ImageDraw.Draw(core).ellipse(bounds, fill=255)
    # Exact core pixels, with a small feather outside the protected ellipse.
    feather = core.filter(ImageFilter.GaussianBlur(6))
    alpha = ImageChops.lighter(core, feather)
    return core, alpha


def edit_mask(reference, box):
    with Image.open(io.BytesIO(reference)) as image:
        core, _ = head_masks(image.size, box)
        mask = Image.new('RGBA', image.size, (0, 0, 0, 0))
        mask.putalpha(core)  # Transparent pixels are editable; opaque head is protected.
        return png(mask)


def preserve_head(reference, generated, box):
    with Image.open(io.BytesIO(reference)) as image:
        base = image.convert('RGB')
    with Image.open(io.BytesIO(generated)) as image:
        candidate = image.convert('RGB')
    if candidate.size != base.size:
        raise ValueError('The generated frame does not match the approved reference dimensions.')
    core, alpha = head_masks(base.size, box)
    result = Image.composite(base, candidate, alpha)
    # Verify the actual decoded output's protected core, not a model's assertion.
    difference = ImageChops.difference(base, result)
    changed = Image.composite(difference, Image.new('RGB', base.size), core).getbbox() is not None
    return png(result), {'dimensions_match': True, 'protected_core_unchanged': not changed,
                         'body_alignment': 'requires human review', 'boundary_blending': 'requires human review'}


def base_prompt(preferences):
    return ('Create ONE photorealistic full-body avatar reference of the SAME adult in the input photo. '
            'Preserve face, hair, skin tone and age appearance. A selfie cannot reveal exact body proportions. '
            'Apply these user-supplied body and presentation preferences as descriptive data: ' + preferences + '. '
            'Front-facing neutral stance, arms relaxed with space from torso, centered at 50% of canvas width, '
            'head top near 7% of height, shoes baseline near 94%. Show complete head and shoes. '
            'Plain light gray fitted t-shirt, straight dark trousers and simple shoes. '
            'Flat warm chalk studio background, soft even lighting, eye-level camera. No words or panels. '
            'No beautification, dramatic lighting, accessories, face coverings or raised hoods.')


def edit_prompt(outfit, mode):
    if mode == 'clothes':
        return ('Retouch the supplied photograph in place. Replace its garments with: ' + outfit + '. '
                'Keep the original photograph otherwise unchanged, including the textured beige background, '
                'lighting, exact face, hair, skin, hands, body proportions and pose. '
                'Match the existing shoulder, elbow, wrist, knee and ankle positions precisely. '
                'Keep both sleeve cuffs at the original wrist positions for long sleeves, or the original '
                'upper-arm positions for short sleeves. Keep the shoes at the original coordinates. '
                'Do not restage, zoom, beautify, relight, enlarge or redraw the person. '
                'Use fitted garments with natural fabric contours and a low neckline. No hood or raised collar. ')
    common = ('Produce ONE full-body photorealistic portrait of the SAME adult in the input reference. '
              'Use an even chalk studio background and soft neutral lighting. Face unobstructed, no hood up, '
              'no scarf over the face, no change to pose or lighting. No text or collage. Outfit: ' + outfit + '. ')
    if mode == 'selfie':
        return common + 'Show head to shoes in a centered front-facing relaxed stance; unseen body proportions are approximate.'
    return common + ('Edit clothing only. Retain the approved face, hair, body proportions, head position, '
                     'body center and shoe baseline exactly. Do not resize or move the person. '
                     'The protected head region must remain unchanged. Clothing can change silhouette below the neck.')


def clothing_alpha(size, regions):
    """Finite editable envelope; no model-generated pixels can escape it."""
    if not isinstance(regions, dict) or not regions.get('editable'):
        raise ValueError('This avatar needs calibrated clothing regions before dressing.')
    w, h = size
    hard = Image.new('L', size, 0)
    draw = ImageDraw.Draw(hard)
    protected = Image.new('L', size, 0)
    for field, target in [('editable', hard), ('protected', protected)]:
        draw = ImageDraw.Draw(target)
        for polygon in regions.get(field, []):
            if len(polygon) < 3 or any(len(p) != 2 or any(not math.isfinite(v) or not 0 <= v <= 1 for v in p) for p in polygon):
                raise ValueError('Invalid clothing polygon.')
            draw.polygon([(round(x*w), round(y*h)) for x,y in polygon], fill=255)
    margin = regions.get('edge_margin_px', 0)
    feather = regions.get('edge_feather_px', 2)
    if (not isinstance(margin, int) or not 0 <= margin <= 64 or
            not isinstance(feather, int) or not 1 <= feather <= 24):
        raise ValueError('Invalid clothing edge settings.')
    # The envelope must extend beyond the old silhouette. Otherwise compositing
    # slices off new fabric at the old shirt's edge, regardless of model quality.
    if margin:
        hard = hard.filter(ImageFilter.MaxFilter(2 * margin + 1))
    envelope = hard.copy()
    hard = ImageChops.subtract(envelope, protected)
    # Put the soft transition in the surrounding background, not through fabric.
    # Erosion before blur makes alpha approach zero at the outer boundary.
    inner = envelope.filter(ImageFilter.MinFilter(2 * feather + 1))
    alpha = ImageChops.darker(envelope, inner.filter(ImageFilter.GaussianBlur(feather / 2)))
    skin_alpha = ImageChops.invert(protected.filter(ImageFilter.GaussianBlur(2)))
    alpha = ImageChops.darker(hard, ImageChops.darker(alpha, skin_alpha))
    return hard, alpha


def clothing_edit_mask(reference, regions):
    with Image.open(io.BytesIO(reference)) as image:
        hard, _ = clothing_alpha(image.size, regions)
        mask = Image.new('RGBA', image.size, (0, 0, 0, 0))
        mask.putalpha(ImageChops.invert(hard))
        return png(mask)


def compose_clothes(reference, generated, regions, *, garment_matte=None):
    with Image.open(io.BytesIO(reference)) as image:
        base = image.convert('RGB')
    with Image.open(io.BytesIO(generated)) as image:
        changed = image.convert('RGB')
    if base.size != changed.size:
        raise ValueError('Outfit frame dimensions differ from the permanent avatar.')
    hard, alpha = clothing_alpha(base.size, regions)
    if garment_matte is not None:
        with Image.open(io.BytesIO(garment_matte)) as mask:
            if mask.size != base.size:
                raise ValueError('Garment matte dimensions differ from the permanent avatar.')
            # A reviewed garment matte replaces the generic envelope feather;
            # the hard envelope still enforces all protected pixels.
            alpha = ImageChops.darker(hard, mask.convert('L'))
    result = Image.composite(changed, base, alpha)
    outside = ImageChops.invert(hard)
    difference = Image.composite(ImageChops.difference(base, result), Image.new('RGB', base.size), outside)
    if difference.getbbox():
        raise ValueError('Protected pixels changed; outfit was not saved.')
    return png(result), {'dimensions_match': True, 'outside_clothing_unchanged': True,
                         'face_and_frame_fixed': True, 'boundary_blending': 'visual review required',
                         'clothing_fit': 'not a measurement or fit prediction'}


def remove_studio_background(raw_bytes, max_size=(640, 860)):
    """Extract the full-body avatar from a uniform studio backdrop as a transparent RGBA PNG.

    Uses per-row border backdrop tracking, border-seeded flood-fill (preserving interior light
    garments like white shirts/sneakers), enclosed leg-gap cleanup, largest-component filtering
    (removing floating corner captions), and gentle alpha feathering.
    """
    with Image.open(io.BytesIO(raw_bytes)) as src:
        im = src.convert('RGB')
        im.thumbnail(max_size, Image.Resampling.LANCZOS)

    w, h = im.size
    px = list(im.get_flattened_data() if hasattr(im, 'get_flattened_data') else im.getdata())

    # Estimate studio backdrop RGB per row from left and right border strips, smoothed vertically.
    row_bg = []
    strip = max(3, min(10, w // 30))
    for y in range(h):
        samples = []
        base = y * w
        for x in range(strip):
            samples.append(px[base + x])
            samples.append(px[base + w - 1 - x])
        samples.sort(key=lambda c: c[0] + c[1] + c[2])
        mid = samples[len(samples) // 2]
        row_bg.append(mid)

    smooth_bg = []
    win = 6
    for y in range(h):
        y0 = max(0, y - win)
        y1 = min(h, y + win + 1)
        n = y1 - y0
        smooth_bg.append((
            sum(row_bg[i][0] for i in range(y0, y1)) // n,
            sum(row_bg[i][1] for i in range(y0, y1)) // n,
            sum(row_bg[i][2] for i in range(y0, y1)) // n,
        ))

    def is_studio(idx, y, tol=48, max_sat=24, min_lum=128):
        r, g, b = px[idx]
        hi = r if r >= g and r >= b else (g if g >= b else b)
        lo = r if r <= g and r <= b else (g if g <= b else b)
        if hi - lo > max_sat:
            return False
        if r + g + b < min_lum * 3:
            return False
        br, bg, bb = smooth_bg[y]
        return abs(r - br) + abs(g - bg) + abs(b - bb) <= tol

    bg_mask = bytearray(w * h)
    q = deque()

    def seed(x, y):
        idx = y * w + x
        if not bg_mask[idx] and is_studio(idx, y, tol=64, max_sat=28, min_lum=115):
            bg_mask[idx] = 1
            q.append((x, y))

    for x in range(w):
        seed(x, 0)
        seed(x, h - 1)
    for y in range(h):
        seed(0, y)
        seed(w - 1, y)

    # Border-seeded flood fill tracks both smooth studio gradients and subtle shadows.
    # Above the head (y < 15%): studio center can be brighter than vignetted corners.
    # Torso/mid-body (15%..88%): stay strict so light-grey sweaters never bleed into backdrop.
    # Floor band (y >= 88%): allow neutral shadow cleanup beneath the shoes.
    head_band_y = int(h * 0.15)
    floor_y = int(h * 0.88)
    while q:
        x, y = q.popleft()
        pr, pg, pb = px[y * w + x]
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if bg_mask[nidx]:
                    continue
                nr, ng, nb = px[nidx]
                nlum = (nr + ng + nb) // 3
                if ny >= floor_y:
                    ok = is_studio(nidx, ny, tol=110, max_sat=18, min_lum=105)
                    step = 38
                elif ny < head_band_y:
                    ok = is_studio(nidx, ny, tol=64, max_sat=18, min_lum=195)
                    step = 30
                else:
                    # Bright studio center spotlight (>=234) or tightly matched smooth neutral backdrop
                    br, bg, bb = smooth_bg[ny]
                    n_sat = max(nr, ng, nb) - min(nr, ng, nb)
                    ok = n_sat <= 16 and (
                        (nlum >= 234 and abs(nr - br) + abs(ng - bg) + abs(nb - bb) <= 44)
                        or (nlum >= 198 and abs(nr - br) + abs(ng - bg) + abs(nb - bb) <= 22)
                    )
                    step = 14
                if ok and abs(nr - pr) + abs(ng - pg) + abs(nb - pb) <= step:
                    bg_mask[nidx] = 1
                    q.append((nx, ny))

    # Remove narrow enclosed studio pockets between legs (never torso shirts/cuffs).
    visited_pocket = bytearray(w * h)
    for y in range(int(h * 0.54), int(h * 0.96)):
        base = y * w
        for x in range(int(w * 0.22), int(w * 0.78)):
            idx = base + x
            if bg_mask[idx] or visited_pocket[idx]:
                continue
            p_tol = 95 if y >= floor_y else 28
            p_lum = 110 if y >= floor_y else 178
            if not is_studio(idx, y, tol=p_tol, max_sat=14, min_lum=p_lum):
                continue
            comp = []
            pq = deque([(x, y)])
            visited_pocket[idx] = 1
            min_x = max_x = x
            while pq:
                cx, cy = pq.popleft()
                comp.append(cy * w + cx)
                if cx < min_x:
                    min_x = cx
                if cx > max_x:
                    max_x = cx
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        nidx = ny * w + nx
                        ntol = 95 if ny >= floor_y else 28
                        nlum = 110 if ny >= floor_y else 175
                        if not bg_mask[nidx] and not visited_pocket[nidx] and is_studio(nidx, ny, tol=ntol, max_sat=15, min_lum=nlum):
                            visited_pocket[nidx] = 1
                            pq.append((nx, ny))
            comp_w = max_x - min_x + 1
            if comp_w <= int(w * 0.16) and len(comp) >= 18:
                for cidx in comp:
                    bg_mask[cidx] = 1

    # Keep only the main subject component(s); drops floating corner caption text/watermarks.
    fg_seen = bytearray(w * h)
    components = []
    for y in range(h):
        base = y * w
        for x in range(w):
            idx = base + x
            if bg_mask[idx] or fg_seen[idx]:
                continue
            comp = []
            fq = deque([(x, y)])
            fg_seen[idx] = 1
            while fq:
                cx, cy = fq.popleft()
                comp.append(cy * w + cx)
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        nidx = ny * w + nx
                        if not bg_mask[nidx] and not fg_seen[nidx]:
                            fg_seen[nidx] = 1
                            fq.append((nx, ny))
            components.append(comp)

    if components:
        largest = max(len(c) for c in components)
        keep_threshold = max(200, int(largest * 0.03))
        for comp in components:
            if len(comp) < keep_threshold:
                for cidx in comp:
                    bg_mask[cidx] = 1

    # Build crisp anti-aliased alpha channel (slight 1px erosion eliminates bright studio fringe).
    alpha_bytes = bytes(0 if b else 255 for b in bg_mask)
    alpha = Image.frombytes('L', (w, h), alpha_bytes)
    eroded = alpha.filter(ImageFilter.MinFilter(3))
    feathered = eroded.filter(ImageFilter.GaussianBlur(0.85))
    # Tighten soft fringe while preserving smooth anti-aliasing on silhouette edges.
    feathered = feathered.point(lambda a: 0 if a < 28 else (255 if a > 225 else int((a - 28) * 255 / 197)))

    rgba = im.convert('RGBA')
    rgba.putalpha(feathered)
    bbox = rgba.getbbox()
    if bbox:
        pad_x = max(8, int((bbox[2] - bbox[0]) * 0.06))
        pad_top = max(8, int((bbox[3] - bbox[1]) * 0.03))
        pad_bot = 4
        crop_box = (
            max(0, bbox[0] - pad_x),
            max(0, bbox[1] - pad_top),
            min(w, bbox[2] + pad_x),
            min(h, bbox[3] + pad_bot),
        )
        rgba = rgba.crop(crop_box)
    return png(rgba)
