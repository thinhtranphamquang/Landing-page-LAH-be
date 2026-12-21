-- src/database/seeds/sample_data.sql (local development data only; never run against Production)

INSERT INTO category (category_id, label) VALUES
  ('music', 'MUSIC'),
  ('merch', 'MERCH')
ON CONFLICT (category_id) DO NOTHING;

INSERT INTO product (product_id, category_id, title, type, price, status, ships_on, image_url, availability_note, description, href) VALUES
  (
    'pre-prema-vinyl', 'music', 'Pre: Prema', 'VINYL', 29.99, 'PRE_ORDER', 'May 1, 2026',
    'https://i.ytimg.com/vi/grxFds2cCyo/hqdefault.jpg',
    'This item is currently available for pre-order only.',
    ARRAY[
      'A limited vinyl pressing built around LAH''s most recent release cycle, designed with a clean collector-first package.',
      'Features premium print treatment, full-size artwork, and updated mastering prepared for physical playback.',
      'Limited to 4 copies per customer.'
    ],
    '/store/product/pre-prema-vinyl'
  ),
  (
    'pre-prema-cd', 'music', 'Pre: Prema', 'CD', 15.99, 'AVAILABLE', 'In stock',
    'https://i.ytimg.com/vi/upC0R-u8XhQ/hqdefault.jpg',
    'Ships worldwide while stock lasts.',
    ARRAY[
      'Compact disc edition for listeners who want the physical release in a smaller format.',
      'Includes lyric booklet and updated cover treatment aligned with the current store direction.'
    ],
    '/store/product/pre-prema-cd'
  ),
  (
    'pre-prema-digital', 'music', 'Pre: Prema', 'DIGITAL', 9.99, 'AVAILABLE', 'Instant delivery',
    'https://i.ytimg.com/vi/U5rayJw0Pg8/hqdefault.jpg',
    'Digital delivery link is sent immediately after purchase.',
    ARRAY[
      'High-quality digital edition with instant access once the order is confirmed.',
      'A clean option for listeners who want direct playback access without waiting for shipping.'
    ],
    '/store/product/pre-prema-digital'
  ),
  (
    'live-session-single', 'music', 'Live Session Collection', 'SINGLE PACK', 12.50, 'AVAILABLE', 'In stock',
    'https://i.ytimg.com/vi/lrv8MHoMTmY/hqdefault.jpg',
    'Limited pressing for the current live arrangement series.',
    ARRAY[
      'A compact release collecting selected live session recordings into one physical package.',
      'Prepared for fans who want a more intimate document of LAH''s live performance material.'
    ],
    '/store/product/live-session-single'
  ),
  (
    'collector-bundle', 'music', 'Collector Bundle', 'BUNDLE', 54.00, 'PRE_ORDER', 'May 20, 2026',
    'https://i.ytimg.com/vi/grxFds2cCyo/hqdefault.jpg',
    'Bundle stock is limited and may not be restocked after the first release window.',
    ARRAY[
      'Bundle edition combining the key physical release formats from the current era.',
      'Built as a premium store option for fans who want the full package in one order.'
    ],
    '/store/product/collector-bundle'
  ),
  (
    'logo-tee-black', 'merch', 'Logo T-shirt', 'APPAREL', 34.00, 'AVAILABLE', 'In stock',
    '/images/artist-intro.jpg',
    'Soft cotton fit. Please review sizing before ordering.',
    ARRAY[
      'Minimal black tee featuring LAH branding with a clean front graphic treatment.',
      'Built to sit naturally inside the same visual language as the site and store layout.'
    ],
    '/store/product/logo-tee-black'
  ),
  (
    'signature-hoodie', 'merch', 'Signature Hoodie', 'APPAREL', 62.00, 'PRE_ORDER', 'June 12, 2026',
    '/images/artist-intro.jpg',
    'Pre-order item. Production starts after the current order window closes.',
    ARRAY[
      'Heavyweight hoodie with understated LAH signature detailing.',
      'Made for fans who want a quieter piece that still feels tied to the artist identity.'
    ],
    '/store/product/signature-hoodie'
  ),
  (
    'tour-poster-set', 'merch', 'Tour Poster Set', 'PRINT', 24.00, 'AVAILABLE', 'In stock',
    '/images/artist-intro.jpg',
    'Packed flat in a protective sleeve.',
    ARRAY[
      'A curated poster set drawn from the current visual era and performance campaign.',
      'Printed on heavyweight stock with enough negative space to preserve the minimalist look.'
    ],
    '/store/product/tour-poster-set'
  ),
  (
    'artist-cap', 'merch', 'LAH Cap', 'ACCESSORY', 28.00, 'AVAILABLE', 'In stock',
    '/images/artist-intro.jpg',
    'Adjustable fit.',
    ARRAY[
      'Simple embroidered cap with tonal LAH branding.',
      'Designed to stay understated while remaining consistent with the store''s clean e-commerce styling.'
    ],
    '/store/product/artist-cap'
  ),
  (
    'photo-zine', 'merch', 'Photo Zine', 'BOOK', 19.00, 'AVAILABLE', 'In stock',
    '/images/artist-intro.jpg',
    'Printed in a limited run.',
    ARRAY[
      'A small-format print zine featuring artist portraits, live stills, and selected visual notes.',
      'Designed to feel tactile and collectible without overwhelming the rest of the store layout.'
    ],
    '/store/product/photo-zine'
  )
ON CONFLICT (product_id) DO NOTHING;