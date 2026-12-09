import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field, Preview } from '../../core/types';

/**
 * TIFF's structure, which EXIF borrows. A byte order ("II" little-, "MM"
 * big-endian), 42, and the offset of the first IFD (image file directory): a
 * count, then 12-byte entries (tag, type, count, and the value, or its offset
 * when it's over 4 bytes), then the offset of the next IFD. In a TIFF file each
 * IFD in the chain is a page; in EXIF (inside a JPEG's APP1), IFD0 describes the
 * picture and IFD1 its thumbnail. Either can point to Exif, GPS and
 * Interoperability IFDs. Offsets count from the byte order mark. After TIFF 6.0
 * and Exif 2.32 (JEITA CP-3451E), whose names for the tags and for an entry's
 * parts (Tag, Type, Count, Value Offset) are the terms here; Adobe's TIFF
 * Technical Notes 1 and 2, GeoTIFF 1.0, Adobe's DNG Specification and
 * Microsoft's documentation for the other tags named.
 */

/** A tag: the name the specification gives it, a name in words, and what it says. */
type Tag = [term: string, name: string, note?: string];

const OLD_JPEG = 'Part of TIFF 6.0’s old-style JPEG, which TIFF Technical Note 2 replaced.';

/** TIFF 6.0's tags (its Appendix A), and some others' that turn up in TIFF files: Adobe's, GeoTIFF's, DNG's, Microsoft's. */
const TIFF_TAGS: Record<number, Tag> = {
    0x00fe: ['NewSubfileType', 'Kind of picture', 'What this picture is, as bits: 1, a smaller copy of another; 2, one page of many; 4, a transparency mask for another.'],
    0x00ff: ['SubfileType', 'Kind of picture (old)', 'What this picture is, as TIFF before 6.0 said it. NewSubfileType replaces it.'],
    0x0100: ['ImageWidth', 'Width', 'How many pixels wide the picture is.'],
    0x0101: ['ImageLength', 'Height', 'How many rows of pixels high the picture is.'],
    0x0102: ['BitsPerSample', 'Bits per sample', 'How many bits each of a pixel’s samples takes, one number for each sample (red, green and blue, say).'],
    0x0103: ['Compression', 'Compression', 'How the picture data is compressed.'],
    0x0106: ['PhotometricInterpretation', 'Color', 'What the samples mean: shades of gray (and whether 0 is white or black), RGB, a palette’s colors, CMYK and so on.'],
    0x0107: ['Threshholding', 'Thresholding', 'How a black-and-white picture was made from shades of gray. The spec spells its name with two h’s.'],
    0x0108: ['CellWidth', 'Dither cell width', 'How wide the dithering pattern was that made a black-and-white picture from shades of gray.'],
    0x0109: ['CellLength', 'Dither cell height', 'How high the dithering pattern was.'],
    0x010a: ['FillOrder', 'Bit order', 'Which end of a byte the first pixel’s bits are in. 1, the most significant bit first, is the norm.'],
    0x010d: ['DocumentName', 'Document name', 'The name of the document the picture was scanned from.'],
    0x010e: ['ImageDescription', 'Description', 'What the picture shows.'],
    0x010f: ['Make', 'Make', 'Who made the scanner or camera.'],
    0x0110: ['Model', 'Model', 'The scanner’s or camera’s model.'],
    0x0111: ['StripOffsets', 'Strip offsets', 'Where each strip of the picture data starts. A strip is a run of whole rows, compressed on its own.'],
    0x0112: ['Orientation', 'Orientation', 'Which way up the picture is: where its first row and first column are meant to be shown.'],
    0x0115: ['SamplesPerPixel', 'Samples per pixel', 'How many samples each pixel has: 1 for gray or a palette, 3 for RGB, more with alpha.'],
    0x0116: ['RowsPerStrip', 'Rows per strip', 'How many rows each strip holds. The last can hold fewer.'],
    0x0117: ['StripByteCounts', 'Strip sizes', 'How many bytes each strip takes, compressed.'],
    0x0118: ['MinSampleValue', 'Lowest sample', 'The least value a sample takes. Only for statistics: it doesn’t change how the picture is shown.'],
    0x0119: ['MaxSampleValue', 'Highest sample', 'The greatest value a sample takes. Only for statistics.'],
    0x011a: ['XResolution', 'Horizontal resolution', 'How many pixels fit in a unit across, the unit being ResolutionUnit’s.'],
    0x011b: ['YResolution', 'Vertical resolution', 'How many pixels fit in a unit down.'],
    0x011c: ['PlanarConfiguration', 'Sample layout', 'Whether a pixel’s samples are kept together, or each kind of sample in a plane of its own.'],
    0x011d: ['PageName', 'Page name', 'The name of the page the picture was scanned from.'],
    0x011e: ['XPosition', 'Left position', 'Where the picture sits on a page, from its left edge, in ResolutionUnit’s units.'],
    0x011f: ['YPosition', 'Top position', 'Where the picture sits on a page, from its top edge.'],
    0x0120: ['FreeOffsets', 'Free space offsets', 'Where unused space in the file starts. The spec doesn’t recommend it.'],
    0x0121: ['FreeByteCounts', 'Free space sizes', 'How many bytes each stretch of unused space takes.'],
    0x0122: ['GrayResponseUnit', 'Gray response unit', 'How precise GrayResponseCurve’s numbers are.'],
    0x0123: ['GrayResponseCurve', 'Gray response curve', 'The optical density of each shade of gray.'],
    0x0124: ['T4Options', 'Group 3 options', 'Options for CCITT Group 3 fax compression: bit 0, 2-D coding; bit 1, uncompressed runs; bit 2, padding before each end-of-line code.'],
    0x0125: ['T6Options', 'Group 4 options', 'Options for CCITT Group 4 fax compression: bit 1, uncompressed runs.'],
    0x0128: ['ResolutionUnit', 'Resolution unit', 'The unit the resolutions count pixels in: inches, centimeters, or none, when only their ratio means anything.'],
    0x0129: ['PageNumber', 'Page number', 'This page’s number, counting from 0, and how many pages there are (0 when that isn’t known).'],
    0x012d: ['TransferFunction', 'Transfer function', 'A table that maps sample values to how bright they should be shown.'],
    0x0131: ['Software', 'Software', 'The program that made the picture.'],
    0x0132: ['DateTime', 'Last changed', 'When the picture was made or last changed, as “YYYY:MM:DD HH:MM:SS”.'],
    0x013b: ['Artist', 'Artist', 'Who made the picture.'],
    0x013c: ['HostComputer', 'Computer', 'The computer and operating system the picture was made on.'],
    0x013d: ['Predictor', 'Predictor', 'A step before LZW or Deflate compression: each sample stored as how it differs from the one before it, which compresses better.'],
    0x013e: ['WhitePoint', 'White point', 'The color of white, as x and y on the CIE 1931 color chart.'],
    0x013f: ['PrimaryChromaticities', 'Primary colors', 'Where red, green and blue are on the CIE 1931 color chart, as x and y each.'],
    0x0140: ['ColorMap', 'Color map', 'The palette: every red, then every green, then every blue, each 16 bits.'],
    0x0141: ['HalftoneHints', 'Halftone hints', 'The shades of gray with detail worth keeping when the picture is printed in halftone.'],
    0x0142: ['TileWidth', 'Tile width', 'How many pixels wide each tile is: a multiple of 16. Tiles are squares of the picture, compressed on their own.'],
    0x0143: ['TileLength', 'Tile height', 'How many pixels high each tile is: a multiple of 16.'],
    0x0144: ['TileOffsets', 'Tile offsets', 'Where each tile starts, row by row of tiles.'],
    0x0145: ['TileByteCounts', 'Tile sizes', 'How many bytes each tile takes, compressed.'],
    0x014a: ['SubIFDs', 'More pictures', 'Where more pictures of this one are: their IFDs, such as a camera raw file’s sensor data or smaller previews (Adobe’s TIFF Technical Note 1).'],
    0x014c: ['InkSet', 'Ink set', 'Whether the separated picture is in CMYK inks or others.'],
    0x014d: ['InkNames', 'Ink names', 'The inks’ names, each ending in a NUL.'],
    0x014e: ['NumberOfInks', 'Number of inks', 'How many inks the picture is separated into.'],
    0x0150: ['DotRange', 'Dot range', 'The sample values for 0% and 100% dots of ink.'],
    0x0151: ['TargetPrinter', 'Target printer', 'What printing the separated picture was made for.'],
    0x0152: ['ExtraSamples', 'Extra samples', 'What the samples after the color ones are: alpha, multiplied into the colors (associated) or not, or unspecified.'],
    0x0153: ['SampleFormat', 'Sample format', 'Whether samples are unsigned integers, signed integers or floating-point numbers.'],
    0x0154: ['SMinSampleValue', 'Lowest sample', 'The least value a sample takes, in its own format. Only for statistics.'],
    0x0155: ['SMaxSampleValue', 'Highest sample', 'The greatest value a sample takes, in its own format.'],
    0x0156: ['TransferRange', 'Transfer range', 'The range TransferFunction’s table covers.'],
    0x015b: ['JPEGTables', 'JPEG tables', 'The quantization and Huffman tables every strip’s or tile’s JPEG data shares, as a JPEG of their own with no picture (TIFF Technical Note 2).'],
    0x0200: ['JPEGProc', 'JPEG process', OLD_JPEG],
    0x0201: ['JPEGInterchangeFormat', 'JPEG at', 'Where a JPEG of its own starts. In EXIF’s IFD1, it’s the thumbnail.'],
    0x0202: ['JPEGInterchangeFormatLength', 'JPEG size', 'How many bytes that JPEG takes.'],
    0x0203: ['JPEGRestartInterval', 'JPEG restart interval', OLD_JPEG],
    0x0205: ['JPEGLosslessPredictors', 'JPEG lossless predictors', OLD_JPEG],
    0x0206: ['JPEGPointTransforms', 'JPEG point transforms', OLD_JPEG],
    0x0207: ['JPEGQTables', 'JPEG quantization tables', OLD_JPEG],
    0x0208: ['JPEGDCTables', 'JPEG DC tables', OLD_JPEG],
    0x0209: ['JPEGACTables', 'JPEG AC tables', OLD_JPEG],
    0x0211: ['YCbCrCoefficients', 'YCbCr coefficients', 'How much red, green and blue make up Y, the brightness, when RGB is turned into YCbCr.'],
    0x0212: ['YCbCrSubSampling', 'YCbCr subsampling', 'How many pixels across and down share one Cb and one Cr sample.'],
    0x0213: ['YCbCrPositioning', 'YCbCr positioning', 'Where each Cb and Cr sample sits among the pixels that share it: in their middle, or on the first.'],
    0x0214: ['ReferenceBlackWhite', 'Black and white points', 'The sample values for black and for white, a pair for each component.'],
    0x02bc: ['XMP', 'XMP metadata', 'Adobe’s XMP metadata, as XML.'],
    0x4746: ['Rating', 'Rating (Windows)', 'Stars from 0 to 5, as Windows sets them.'],
    0x4749: ['RatingPercent', 'Rating in percent (Windows)', 'The rating as Windows also keeps it, from 0 to 99.'],
    0x8298: ['Copyright', 'Copyright', 'A copyright notice: the photographer’s, then the editor’s, each ending in a NUL.'],
    0x830e: ['ModelPixelScale', 'Pixel scale (GeoTIFF)', 'How big a pixel is on the map: across, down and in height.'],
    0x83bb: ['IPTC-NAA', 'IPTC metadata', 'Captions, keywords and credits, as news agencies’ IPTC standard keeps them.'],
    0x8482: ['ModelTiepoint', 'Tie points (GeoTIFF)', 'Pixels, and the places on the map they match.'],
    0x85d8: ['ModelTransformation', 'Transformation (GeoTIFF)', 'A matrix that turns a pixel’s position into a place on the map.'],
    0x8649: ['Photoshop', 'Photoshop resources', 'Photoshop’s image resources: its settings, paths and the like.'],
    0x8769: ['ExifIFDPointer', 'EXIF', 'Where the Exif IFD starts: the camera’s settings when the picture was taken.'],
    0x8773: ['ICCProfile', 'ICC profile', 'An ICC color profile, which says exactly what the colors mean.'],
    0x87af: ['GeoKeyDirectory', 'Geo keys (GeoTIFF)', 'The GeoTIFF keys: which projection and datum the map uses.'],
    0x87b0: ['GeoDoubleParams', 'Geo numbers (GeoTIFF)', 'Floating-point values the geo keys point to.'],
    0x87b1: ['GeoAsciiParams', 'Geo text (GeoTIFF)', 'Text the geo keys point to.'],
    0x8825: ['GPSInfoIFDPointer', 'GPS', 'Where the GPS IFD starts: where the picture was taken.'],
    0x9c9b: ['XPTitle', 'Title (Windows)', 'A title, as Windows sets it: UTF-16 text in bytes.'],
    0x9c9c: ['XPComment', 'Comment (Windows)', 'A comment, as Windows sets it: UTF-16 text in bytes.'],
    0x9c9d: ['XPAuthor', 'Author (Windows)', 'The author, as Windows sets it: UTF-16 text in bytes.'],
    0x9c9e: ['XPKeywords', 'Keywords (Windows)', 'Keywords, as Windows sets them: UTF-16 text in bytes.'],
    0x9c9f: ['XPSubject', 'Subject (Windows)', 'The subject, as Windows sets it: UTF-16 text in bytes.'],
    0xa480: ['GDALMetadata', 'GDAL metadata', 'The GDAL library’s metadata, as XML.'],
    0xa481: ['GDALNoData', 'No-data value (GDAL)', 'The sample value that means no data, as text.'],
    0xc4a5: ['PrintIM', 'Print Image Matching', 'Epson’s print settings.'],
    0xc612: ['DNGVersion', 'DNG version', 'Which version of Adobe’s DNG raw format the file follows.'],
    0xc613: ['DNGBackwardVersion', 'Oldest DNG reader', 'The oldest DNG version a reader can be and still read the file.'],
    0xc614: ['UniqueCameraModel', 'Camera model (DNG)', 'The camera’s model, as raw converters look it up.'],
    0xc621: ['ColorMatrix1', 'Color matrix 1 (DNG)', 'A matrix from CIE XYZ to the camera’s colors, under the first calibration light.'],
    0xc622: ['ColorMatrix2', 'Color matrix 2 (DNG)', 'A matrix from CIE XYZ to the camera’s colors, under the second calibration light.'],
    0xc627: ['AnalogBalance', 'Analog balance (DNG)', 'The gain the camera applied to each color before it was digitized.'],
    0xc628: ['AsShotNeutral', 'Neutral as shot (DNG)', 'What a neutral gray was, in the camera’s colors, when the picture was taken.'],
    0xc62f: ['CameraSerialNumber', 'Camera serial number', 'The camera’s serial number.'],
    0xc630: ['DNGLensInfo', 'Lens (DNG)', 'The lens’s shortest and longest focal lengths, and its widest apertures at each.'],
    0xc634: ['DNGPrivateData', 'Private data (DNG)', 'Data the raw converter keeps for itself.'],
    0xc65a: ['CalibrationIlluminant1', 'Calibration light 1 (DNG)', 'The light ColorMatrix1 is for.'],
    0xc65b: ['CalibrationIlluminant2', 'Calibration light 2 (DNG)', 'The light ColorMatrix2 is for.'],
    0xea1c: ['Padding', 'Padding (Windows)', 'Space Windows leaves so the metadata can grow without moving.'],
};

/** Exif 2.32's tags (JEITA CP-3451E), in the Exif IFD. */
const EXIF_TAGS: Record<number, Tag> = {
    0x829a: ['ExposureTime', 'Exposure time', 'How long the shutter was open.'],
    0x829d: ['FNumber', 'F-number', 'The aperture, as an f-number: the focal length over the opening’s width.'],
    0x8822: ['ExposureProgram', 'Exposure program', 'How the camera set the exposure.'],
    0x8824: ['SpectralSensitivity', 'Spectral sensitivity', 'Each channel’s sensitivity to light, as ASTM’s standard names it.'],
    0x8827: ['ISOSpeedRatings', 'ISO speed', 'How sensitive the sensor was set to be, as an ISO speed. Exif 2.3 renamed it PhotographicSensitivity.'],
    0x8828: ['OECF', 'Opto-electronic conversion', 'How the camera turned light into sample values (ISO 14524).'],
    0x8830: ['SensitivityType', 'Sensitivity type', 'Which of ISO 12232’s measures the ISO speed is.'],
    0x8832: ['RecommendedExposureIndex', 'Recommended exposure index', 'ISO 12232’s recommended exposure index.'],
    0x9000: ['ExifVersion', 'EXIF version', 'Which version of the Exif standard the data follows, as four digits: “0232” is 2.32.'],
    0x9003: ['DateTimeOriginal', 'Taken', 'When the picture was taken, as “YYYY:MM:DD HH:MM:SS”.'],
    0x9004: ['DateTimeDigitized', 'Digitized', 'When the picture was stored as digital data.'],
    0x9010: ['OffsetTime', 'Time zone of “last changed”', 'The time zone DateTime is in, as ±HH:MM from UTC.'],
    0x9011: ['OffsetTimeOriginal', 'Time zone of “taken”', 'The time zone DateTimeOriginal is in.'],
    0x9012: ['OffsetTimeDigitized', 'Time zone of “digitized”', 'The time zone DateTimeDigitized is in.'],
    0x9101: ['ComponentsConfiguration', 'Components', 'The order of each pixel’s components: Y, Cb, Cr for a JPEG.'],
    0x9102: ['CompressedBitsPerPixel', 'Compressed bits per pixel', 'Roughly how many bits each pixel takes, compressed.'],
    0x9201: ['ShutterSpeedValue', 'Shutter speed (APEX)', 'The shutter speed in APEX units: the exposure time is 1/2 to the power of this.'],
    0x9202: ['ApertureValue', 'Aperture (APEX)', 'The aperture in APEX units: the f-number is √2 to the power of this.'],
    0x9203: ['BrightnessValue', 'Brightness (APEX)', 'How bright the subject was, in APEX units.'],
    0x9204: ['ExposureBiasValue', 'Exposure compensation', 'How much brighter or darker than metered the exposure was set, in EV.'],
    0x9205: ['MaxApertureValue', 'Widest aperture (APEX)', 'The lens’s widest aperture, in APEX units.'],
    0x9206: ['SubjectDistance', 'Subject distance', 'How far away the subject was, in meters.'],
    0x9207: ['MeteringMode', 'Metering mode', 'How the camera measured the light.'],
    0x9208: ['LightSource', 'Light source', 'The kind of light, as the white balance took it.'],
    0x9209: ['Flash', 'Flash', 'Whether the flash fired, and how it was set.'],
    0x920a: ['FocalLength', 'Focal length', 'The lens’s focal length, in millimeters.'],
    0x9214: ['SubjectArea', 'Subject area', 'Where the subject is in the picture: a point, a circle or a rectangle.'],
    0x927c: ['MakerNote', 'Maker note', 'Data in the camera maker’s own format.'],
    0x9286: ['UserComment', 'User comment', 'A comment, after 8 bytes naming its character set.'],
    0x9290: ['SubSecTime', 'Fraction of a second, “last changed”', 'The fraction of a second DateTime leaves out, as digits.'],
    0x9291: ['SubSecTimeOriginal', 'Fraction of a second, “taken”', 'The fraction of a second DateTimeOriginal leaves out.'],
    0x9292: ['SubSecTimeDigitized', 'Fraction of a second, “digitized”', 'The fraction of a second DateTimeDigitized leaves out.'],
    0xa000: ['FlashpixVersion', 'FlashPix version', 'Which version of Kodak’s FlashPix format the data follows, as four digits.'],
    0xa001: ['ColorSpace', 'Color space', 'sRGB, or uncalibrated: often Adobe RGB, which the Interoperability IFD then says.'],
    0xa002: ['PixelXDimension', 'Width', 'How many pixels wide the picture is, as the camera stored it.'],
    0xa003: ['PixelYDimension', 'Height', 'How many pixels high the picture is.'],
    0xa004: ['RelatedSoundFile', 'Sound file', 'The name of a sound recorded with the picture.'],
    0xa005: ['InteroperabilityIFDPointer', 'Interoperability', 'Where the Interoperability IFD starts: which rules the file follows.'],
    0xa20b: ['FlashEnergy', 'Flash energy', 'How strong the flash was, in beam candle power seconds.'],
    0xa20c: ['SpatialFrequencyResponse', 'Spatial frequency response', 'How sharp the camera is, as ISO 12233 measures it.'],
    0xa20e: ['FocalPlaneXResolution', 'Sensor resolution across', 'How many pixels fit in a unit across the sensor.'],
    0xa20f: ['FocalPlaneYResolution', 'Sensor resolution down', 'How many pixels fit in a unit down the sensor.'],
    0xa210: ['FocalPlaneResolutionUnit', 'Sensor resolution unit', 'The unit the sensor resolutions count pixels in.'],
    0xa214: ['SubjectLocation', 'Subject location', 'Where the subject is in the picture, as a pixel.'],
    0xa215: ['ExposureIndex', 'Exposure index', 'The exposure index chosen on the camera.'],
    0xa217: ['SensingMethod', 'Sensor type', 'What kind of sensor the camera has.'],
    0xa300: ['FileSource', 'Source', 'What made the picture: 3 is a digital camera.'],
    0xa301: ['SceneType', 'Scene type', '1 says the picture was photographed directly.'],
    0xa302: ['CFAPattern', 'Color filter pattern', 'The pattern of the color filters over the sensor’s pixels.'],
    0xa401: ['CustomRendered', 'Custom processing', 'Whether the picture was processed specially, such as for a portrait.'],
    0xa402: ['ExposureMode', 'Exposure mode', 'Whether the exposure was set automatically, by hand, or bracketed.'],
    0xa403: ['WhiteBalance', 'White balance', 'Whether the white balance was set automatically or by hand.'],
    0xa404: ['DigitalZoomRatio', 'Digital zoom', 'How far the picture was zoomed digitally. 0 means it wasn’t.'],
    0xa405: ['FocalLengthIn35mmFilm', 'Focal length in 35 mm terms', 'The focal length that would give the same view on 35 mm film.'],
    0xa406: ['SceneCaptureType', 'Scene type', 'The kind of scene the camera was set for.'],
    0xa407: ['GainControl', 'Gain', 'How much the picture’s signal was amplified.'],
    0xa408: ['Contrast', 'Contrast', 'How the camera set the contrast.'],
    0xa409: ['Saturation', 'Saturation', 'How the camera set the saturation.'],
    0xa40a: ['Sharpness', 'Sharpness', 'How the camera set the sharpening.'],
    0xa40b: ['DeviceSettingDescription', 'Device settings', 'The camera’s settings, in its maker’s terms.'],
    0xa40c: ['SubjectDistanceRange', 'Subject distance range', 'Roughly how far away the subject was.'],
    0xa420: ['ImageUniqueID', 'Picture ID', 'An ID for the picture, as 32 hexadecimal digits.'],
    0xa430: ['CameraOwnerName', 'Camera owner', 'Whose camera it is.'],
    0xa431: ['BodySerialNumber', 'Camera serial number', 'The camera body’s serial number.'],
    0xa432: ['LensSpecification', 'Lens', 'The lens’s shortest and longest focal lengths, and its widest apertures at each.'],
    0xa433: ['LensMake', 'Lens make', 'Who made the lens.'],
    0xa434: ['LensModel', 'Lens model', 'The lens’s model.'],
    0xa435: ['LensSerialNumber', 'Lens serial number', 'The lens’s serial number.'],
    0xa500: ['Gamma', 'Gamma', 'The gamma the picture’s samples are encoded with.'],
    0xea1c: ['Padding', 'Padding (Windows)', 'Space Windows leaves so the metadata can grow without moving.'],
};

/** Exif's GPS tags, in the GPS IFD. */
const GPS_TAGS: Record<number, Tag> = {
    0x00: ['GPSVersionID', 'GPS version', 'Which version of the GPS tags the data follows, as four numbers: 2.3.0.0 for Exif 2.32.'],
    0x01: ['GPSLatitudeRef', 'North or south', '“N” for north of the equator, “S” for south.'],
    0x02: ['GPSLatitude', 'Latitude', 'How far north or south, as degrees, minutes and seconds.'],
    0x03: ['GPSLongitudeRef', 'East or west', '“E” for east of Greenwich, “W” for west.'],
    0x04: ['GPSLongitude', 'Longitude', 'How far east or west, as degrees, minutes and seconds.'],
    0x05: ['GPSAltitudeRef', 'Above or below sea level', '0 for above sea level, 1 for below.'],
    0x06: ['GPSAltitude', 'Altitude', 'How high, in meters.'],
    0x07: ['GPSTimeStamp', 'Time (UTC)', 'The time of the GPS fix, in UTC, as hours, minutes and seconds.'],
    0x08: ['GPSSatellites', 'Satellites', 'The satellites used for the fix.'],
    0x09: ['GPSStatus', 'Receiver status', '“A” while measuring, “V” when the measurement was interrupted.'],
    0x0a: ['GPSMeasureMode', 'Measurement', '“2” for a two-dimensional fix, “3” for three-dimensional.'],
    0x0b: ['GPSDOP', 'Precision (DOP)', 'How precise the fix was, as a dilution of precision: the lower, the better.'],
    0x0c: ['GPSSpeedRef', 'Speed unit', '“K” for kilometers an hour, “M” miles, “N” knots.'],
    0x0d: ['GPSSpeed', 'Speed', 'How fast the receiver was moving.'],
    0x0e: ['GPSTrackRef', 'Direction of travel reference', '“T” for true north, “M” for magnetic north.'],
    0x0f: ['GPSTrack', 'Direction of travel', 'Which way the receiver was moving, in degrees.'],
    0x10: ['GPSImgDirectionRef', 'Direction faced reference', '“T” for true north, “M” for magnetic north.'],
    0x11: ['GPSImgDirection', 'Direction faced', 'Which way the camera was pointing, in degrees.'],
    0x12: ['GPSMapDatum', 'Map datum', 'The geodetic datum the position is in, such as WGS-84.'],
    0x13: ['GPSDestLatitudeRef', 'Destination north or south', '“N” or “S”.'],
    0x14: ['GPSDestLatitude', 'Destination latitude', 'The destination’s latitude.'],
    0x15: ['GPSDestLongitudeRef', 'Destination east or west', '“E” or “W”.'],
    0x16: ['GPSDestLongitude', 'Destination longitude', 'The destination’s longitude.'],
    0x17: ['GPSDestBearingRef', 'Bearing reference', '“T” for true north, “M” for magnetic north.'],
    0x18: ['GPSDestBearing', 'Bearing', 'The bearing to the destination, in degrees.'],
    0x19: ['GPSDestDistanceRef', 'Distance unit', '“K” for kilometers, “M” miles, “N” nautical miles.'],
    0x1a: ['GPSDestDistance', 'Distance', 'How far the destination is.'],
    0x1b: ['GPSProcessingMethod', 'Positioning method', 'How the position was found (GPS, cell towers, by hand), after 8 bytes naming the character set.'],
    0x1c: ['GPSAreaInformation', 'Area', 'The name of the area, after 8 bytes naming the character set.'],
    0x1d: ['GPSDateStamp', 'Date (UTC)', 'The date of the GPS fix, in UTC, as “YYYY:MM:DD”.'],
    0x1e: ['GPSDifferential', 'Differential correction', '1 when the position was corrected by differential GPS.'],
    0x1f: ['GPSHPositioningError', 'Position error', 'How far off the position may be, in meters.'],
};

/** Exif's Interoperability tags. */
const INTEROP_TAGS: Record<number, Tag> = {
    0x0001: ['InteroperabilityIndex', 'Rules followed', '“R98” for DCF’s basic rules (sRGB), “R03” for its Adobe RGB option, “THM” for a thumbnail file.'],
    0x0002: ['InteroperabilityVersion', 'Rules version', 'Which version of those rules, as four digits.'],
    0x1000: ['RelatedImageFileFormat', 'Related file format', 'The format of a file the picture goes with.'],
    0x1001: ['RelatedImageWidth', 'Related picture width', 'How wide that picture is.'],
    0x1002: ['RelatedImageLength', 'Related picture height', 'How high that picture is.'],
};

/** TIFF's compression schemes: the 6.0 ones, and others in common use. */
export const COMPRESSIONS: Record<number, string> = {
    1: 'Uncompressed',
    2: 'CCITT modified Huffman',
    3: 'CCITT Group 3 fax',
    4: 'CCITT Group 4 fax',
    5: 'LZW',
    6: 'JPEG (old-style)',
    7: 'JPEG',
    8: 'Deflate',
    32773: 'PackBits',
    32946: 'Deflate (old code)',
    34712: 'JPEG 2000',
    34892: 'Lossy JPEG (DNG)',
};

export const PHOTOMETRICS: Record<number, string> = {
    0: 'WhiteIsZero',
    1: 'BlackIsZero',
    2: 'RGB',
    3: 'Palette',
    4: 'Transparency mask',
    5: 'CMYK',
    6: 'YCbCr',
    8: 'CIE L*a*b*',
    9: 'ICC L*a*b*',
    10: 'ITU L*a*b*',
    32803: 'Color filter array',
    34892: 'Linear raw',
};

const RESOLUTION_UNIT = { 1: 'None', 2: 'Inches', 3: 'Centimeters' };

/** What a tag's number stands for. */
const MEANINGS: Record<string, Record<number, string>> = {
    Compression: COMPRESSIONS,
    PhotometricInterpretation: PHOTOMETRICS,
    SubfileType: { 1: 'Full resolution', 2: 'Reduced resolution', 3: 'One page of many' },
    Threshholding: { 1: 'None', 2: 'Ordered dither or halftone', 3: 'Error diffusion' },
    FillOrder: { 1: 'Most significant bit first', 2: 'Least significant bit first' },
    Predictor: { 1: 'None', 2: 'Horizontal differencing', 3: 'Floating point' },
    InkSet: { 1: 'CMYK', 2: 'Not CMYK' },
    SampleFormat: { 1: 'Unsigned integer', 2: 'Signed integer', 3: 'Floating point', 4: 'Undefined' },
    ExtraSamples: { 0: 'Unspecified', 1: 'Associated alpha', 2: 'Unassociated alpha' },
    GrayResponseUnit: { 1: 'Tenths', 2: 'Hundredths', 3: 'Thousandths', 4: 'Ten-thousandths', 5: 'Hundred-thousandths' },
    JPEGProc: { 1: 'Baseline', 14: 'Lossless' },
    Orientation: {
        1: 'Normal',
        2: 'Mirrored',
        3: 'Rotated 180°',
        4: 'Mirrored vertically',
        5: 'Mirrored and rotated 270° clockwise',
        6: 'Rotated 90° clockwise',
        7: 'Mirrored and rotated 90° clockwise',
        8: 'Rotated 270° clockwise',
    },
    ResolutionUnit: RESOLUTION_UNIT,
    FocalPlaneResolutionUnit: RESOLUTION_UNIT,
    YCbCrPositioning: { 1: 'Centered', 2: 'Co-sited' },
    PlanarConfiguration: { 1: 'Chunky', 2: 'Planar' },
    ColorSpace: { 1: 'sRGB', 0xffff: 'Uncalibrated' },
    ExposureProgram: {
        0: 'Not defined',
        1: 'Manual',
        2: 'Normal program',
        3: 'Aperture priority',
        4: 'Shutter priority',
        5: 'Creative program',
        6: 'Action program',
        7: 'Portrait mode',
        8: 'Landscape mode',
    },
    MeteringMode: { 0: 'Unknown', 1: 'Average', 2: 'Center-weighted average', 3: 'Spot', 4: 'Multi-spot', 5: 'Pattern', 6: 'Partial', 255: 'Other' },
    LightSource: {
        0: 'Unknown',
        1: 'Daylight',
        2: 'Fluorescent',
        3: 'Tungsten',
        4: 'Flash',
        9: 'Fine weather',
        10: 'Cloudy',
        11: 'Shade',
        17: 'Standard light A',
        18: 'Standard light B',
        19: 'Standard light C',
        20: 'D55',
        21: 'D65',
        22: 'D75',
        23: 'D50',
        24: 'ISO studio tungsten',
        255: 'Other',
    },
    SensingMethod: { 1: 'Not defined', 2: 'One-chip color area', 3: 'Two-chip color area', 4: 'Three-chip color area', 5: 'Color sequential area', 7: 'Trilinear', 8: 'Color sequential linear' },
    CustomRendered: { 0: 'Normal', 1: 'Custom' },
    ExposureMode: { 0: 'Auto', 1: 'Manual', 2: 'Auto bracket' },
    WhiteBalance: { 0: 'Auto', 1: 'Manual' },
    SceneCaptureType: { 0: 'Standard', 1: 'Landscape', 2: 'Portrait', 3: 'Night' },
    GainControl: { 0: 'None', 1: 'Low gain up', 2: 'High gain up', 3: 'Low gain down', 4: 'High gain down' },
    Contrast: { 0: 'Normal', 1: 'Soft', 2: 'Hard' },
    Saturation: { 0: 'Normal', 1: 'Low', 2: 'High' },
    Sharpness: { 0: 'Normal', 1: 'Soft', 2: 'Hard' },
    SubjectDistanceRange: { 0: 'Unknown', 1: 'Macro', 2: 'Close', 3: 'Distant' },
    FileSource: { 3: 'Digital camera' },
    SceneType: { 1: 'Directly photographed' },
    GPSAltitudeRef: { 0: 'Above sea level', 1: 'Below sea level' },
};

/** Bytes per value of each TIFF type. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const TYPE_NAME = ['', 'BYTE', 'ASCII', 'SHORT', 'LONG', 'RATIONAL', 'SBYTE', 'UNDEFINED', 'SSHORT', 'SLONG', 'SRATIONAL', 'FLOAT', 'DOUBLE', 'IFD'];
const TYPE_ABOUT = [
    '',
    '8-bit unsigned integers',
    'text: 7-bit ASCII, ending in a NUL',
    '16-bit unsigned integers',
    '32-bit unsigned integers',
    'fractions: two 32-bit unsigned integers each, the numerator and the denominator',
    '8-bit signed integers',
    'bytes that mean what the tag says they do',
    '16-bit signed integers',
    '32-bit signed integers',
    'fractions: two 32-bit signed integers each',
    '32-bit floating-point numbers',
    '64-bit floating-point numbers',
    'where IFDs are: 32-bit unsigned integers (TIFF Technical Note 1)',
];

/** Tags whose value is a count of pixels, of rows, or a place in the data. */
const PIXELS = new Set(['ImageWidth', 'ImageLength', 'PixelXDimension', 'PixelYDimension', 'TileWidth', 'TileLength', 'CellWidth', 'CellLength', 'RelatedImageWidth', 'RelatedImageLength']);
const POINTERS = new Set(['ExifIFDPointer', 'GPSInfoIFDPointer', 'InteroperabilityIFDPointer']);
const SIZES = new Set(['StripByteCounts', 'TileByteCounts', 'JPEGInterchangeFormatLength', 'FreeByteCounts']);
const PLACES = new Set(['StripOffsets', 'TileOffsets', 'JPEGInterchangeFormat', 'FreeOffsets']);
const DEGREES = new Set(['GPSLatitude', 'GPSLongitude', 'GPSDestLatitude', 'GPSDestLongitude']);
const BEARINGS = new Set(['GPSTrack', 'GPSImgDirection', 'GPSDestBearing']);
const METERS = new Set(['SubjectDistance', 'GPSAltitude', 'GPSHPositioningError']);
const UNITS: Record<number, string> = { 2: 'inch', 3: 'centimeter' };

const num = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 6 });

/** NewSubfileType's bits, in words. */
function subfile(v: number): string {
    const kinds = [v & 1 && 'a smaller copy of another', v & 2 && 'one page of many', v & 4 && 'a transparency mask'].filter(Boolean);
    return kinds.length ? `${v} (${kinds.join(', ')})` : '0 (the picture itself)';
}

/**
 * A tag's values as a person would read them, with their units: `shown` is how they're stored, `numbers` the numbers
 * (rationals divided out), and `unit` the resolution unit the IFD gives, for the resolutions.
 */
function pretty(term: string, shown: string[], numbers: number[], count: number, unit: (tag: string) => number | undefined): string | undefined {
    const [v] = numbers;
    if (v === undefined) return undefined;
    if (PIXELS.has(term) && count === 1) return `${num(v)} pixel${v === 1 ? '' : 's'}`;
    if (term === 'RowsPerStrip' && count === 1) return `${num(v)} row${v === 1 ? '' : 's'}`;
    if (term === 'BitsPerSample') return `${shown.join(', ')} bit${count === 1 && v === 1 ? '' : 's'}`;
    if (SIZES.has(term) && count === 1) return bytesLabel(v);
    if (PLACES.has(term) && count === 1) return `Byte ${num(v)}`;
    if (POINTERS.has(term)) return `Byte ${num(v)}`;
    if (term === 'NewSubfileType') return subfile(v);
    if (term === 'XResolution' || term === 'YResolution' || term === 'FocalPlaneXResolution' || term === 'FocalPlaneYResolution') {
        const per = UNITS[unit(term.startsWith('Focal') ? 'FocalPlaneResolutionUnit' : 'ResolutionUnit') ?? 2];
        return per ? `${num(v)} pixels per ${per}` : `${num(v)} (no unit)`;
    }
    if (term === 'ExposureTime') return `${shown[0]} s`;
    if (term === 'FNumber') return `f/${num(v)}`;
    if (term === 'FocalLength' || term === 'FocalLengthIn35mmFilm') return `${num(v)} mm`;
    if (term === 'ExposureBiasValue') return `${v > 0 ? '+' : ''}${num(v)} EV`;
    if (METERS.has(term)) return `${num(v)} m`;
    if (DEGREES.has(term) && count === 3) return `${num(numbers[0])}° ${num(numbers[1])}′ ${num(numbers[2])}″`;
    if (BEARINGS.has(term)) return `${num(v)}°`;
    if (term === 'GPSTimeStamp' && count === 3) return numbers.map((t, i) => (i < 2 ? String(t).padStart(2, '0') : num(t).padStart(2, '0'))).join(':');
    if (term === 'GPSVersionID') return shown.join('.');
    if (term === 'PageNumber' && count === 2) return numbers[1] ? `Page ${num(v + 1)} of ${num(numbers[1])}` : `Page ${num(v + 1)}`;
    if (term === 'YCbCrSubSampling' && count === 2) return `${v} across, ${numbers[1]} down`;
    return undefined;
}

/** Undefined-type tags that hold four ASCII digits. */
const VERSIONS = new Set(['ExifVersion', 'FlashpixVersion', 'InteroperabilityVersion']);

/** At most this many values are listed; longer arrays are summed up. */
const MAX_VALUES = 16;

/** Where one entry's values are. */
export interface IfdEntry {
    type: number;
    count: number;
    /** The first value's offset in the data: in the entry, or where its offset points. */
    at: number;
}

/** A directory of a picture (a page, a thumbnail, a SubIFD), by tag number. */
export interface Ifd {
    name: string;
    offset: number;
    entries: Map<number, IfdEntry>;
}

export interface Tiff {
    little: boolean;
    fields: Field[];
    /** Every tag read, by name: its first value (a number, or the text). The first picture's tags win over later ones'. */
    tags: Map<string, number | string>;
    /** The directories that describe pictures: the chain in order, then SubIFDs. */
    images: Ifd[];
    /** The GPS position in degrees, when it's there. */
    position?: [number, number];
    /** The EXIF thumbnail (IFD1's JPEG), as absolute offsets. */
    thumbnail?: { offset: number; length: number };
    /** Every value of an entry, as numbers (rationals divided out). */
    values(entry: IfdEntry | undefined): number[];
    warnings: string[];
}

/** For EXIF: the structure inside an APP1 segment, where IFD1 is the thumbnail. */
export const readExif = (data: Uint8Array, base: number, end: number) => readTiff(data, base, end, 'exif');

/** Reads the TIFF structure starting at `base` (the byte order mark) and ending by `end`. */
export function readTiff(data: Uint8Array, base: number, end: number, mode: 'exif' | 'file'): Tiff {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const little = data[base] === 0x49;
    const inside = (at: number, length: number) => at >= base && at + length <= end;
    const u16 = (at: number) => (inside(at, 2) ? view.getUint16(at, little) : 0);
    const u32 = (at: number) => (inside(at, 4) ? view.getUint32(at, little) : 0);
    const rationals = new Map<string, number[]>();
    const visited = new Set<number>();

    /** One value of a tag, as a number. */
    const number = (type: number, at: number): number => {
        switch (type) {
            case 1:
            case 2:
            case 7: return data[at]; // prettier-ignore
            case 3:
                return u16(at);
            case 4:
            case 13: return u32(at); // prettier-ignore
            case 6:
                return (data[at] << 24) >> 24;
            case 8:
                return (u16(at) << 16) >> 16;
            case 9:
                return view.getInt32(at, little);
            case 5: { const d = u32(at + 4); return d ? u32(at) / d : 0; } // prettier-ignore
            case 10: { const d = view.getInt32(at + 4, little); return d ? view.getInt32(at, little) / d : 0; } // prettier-ignore
            case 11:
                return view.getFloat32(at, little);
            case 12:
                return view.getFloat64(at, little);
        }
        return 0;
    };
    const values = (entry: IfdEntry | undefined): number[] => {
        if (!entry || !TYPE_SIZE[entry.type] || !inside(entry.at, entry.count * TYPE_SIZE[entry.type])) return [];
        return Array.from({ length: entry.count }, (_, k) => number(entry.type, entry.at + k * TYPE_SIZE[entry.type]));
    };
    const out: Tiff = { little, fields: [], tags: new Map(), images: [], values, warnings: [] };
    const remember = (tag: string, value: number | string) => out.tags.has(tag) || out.tags.set(tag, value);

    const from = mode === 'exif' ? 'counting from the TIFF header (its byte order mark)' : 'counting from the start of the file';
    const magic = u16(base + 2);
    if (magic !== 42) out.warnings.push(`The TIFF header's number is ${magic}, not the 42 every TIFF has.`);
    out.fields.push({
        name: 'TIFF header',
        offset: base,
        length: 8,
        value: little ? 'Little-endian' : 'Big-endian',
        note: 'Says how numbers are stored, that this is a TIFF, and where the first IFD is.',
        term: 'Image File Header',
        children: [
            field(
                'Byte order',
                base,
                2,
                little ? 'II: little-endian, the lowest byte first' : 'MM: big-endian, the highest byte first',
                'Which order the bytes of every number after it are in. II is for Intel, whose processors work that way; MM for Motorola.',
                'Byte order',
                little ? 'II' : 'MM'
            ),
            field('Magic number', base + 2, 2, magic, 'Always 42, which says the file is a TIFF.'),
            field('First IFD at', base + 4, 4, `Byte ${u32(base + 4).toLocaleString('en-US')}`, `Where the first IFD (image file directory) starts, ${from}.`, undefined, u32(base + 4)),
        ],
    });

    const rational = (type: number, at: number): string => {
        const [n, d] = type === 5 ? [u32(at), u32(at + 4)] : [view.getInt32(at, little), view.getInt32(at + 4, little)];
        if (d === 0) return 'undefined';
        if (n % d === 0) return String(n / d);
        // Exposure times read best as a fraction of a second.
        if (n === 1 || (n > 0 && d % n === 0 && n < d)) return `1/${d / n}`;
        return String(+(n / d).toPrecision(6));
    };

    /** Reads one IFD and those it points to; returns the next one's offset (0 at the end of the chain). */
    const readIfd = (name: string, at: number, names: Record<number, Tag>, image: boolean): number => {
        if (!inside(at, 2) || visited.has(at)) return 0;
        visited.add(at);
        const count = u16(at);
        const children: Field[] = [
            field('Entry count', at, 2, `${count.toLocaleString('en-US')} ${count === 1 ? 'entry' : 'entries'}`, 'How many 12-byte entries follow, each a tag and its values.', undefined, count),
        ];
        const pointers: [string, number, Record<number, Tag>, boolean][] = [];
        const ifd: Ifd = { name, offset: at, entries: new Map() };
        if (image) out.images.push(ifd);
        // The resolution units first, for the resolutions to be read in them.
        const units = new Map<string, number>();
        for (let i = 0; i < count && inside(at + 2 + i * 12, 12); i++) {
            const id = u16(at + 2 + i * 12);
            if ((id === 0x128 || id === 0xa210) && u16(at + 4 + i * 12) === 3) units.set(id === 0x128 ? 'ResolutionUnit' : 'FocalPlaneResolutionUnit', u16(at + 10 + i * 12));
        }
        for (let i = 0; i < count; i++) {
            const entry = at + 2 + i * 12;
            if (!inside(entry, 12)) {
                out.warnings.push(`${name} runs past the end of the ${mode === 'exif' ? 'EXIF data' : 'file'}.`);
                break;
            }
            const id = u16(entry);
            const type = u16(entry + 2);
            const n = u32(entry + 4);
            const size = (TYPE_SIZE[type] ?? 0) * n;
            const valueAt = size <= 4 ? entry + 8 : base + u32(entry + 8);
            ifd.entries.set(id, { type, count: n, at: valueAt });
            const known = names[id] ?? TIFF_TAGS[id];
            const [term, label, about] = known ?? [`Tag 0x${hex(id, 4)}`, `Tag 0x${hex(id, 4)}`, 'A tag none of the specifications read here define: a program’s own.'];
            const tag = term;
            let value: string;
            let raw: string | undefined;
            if (!TYPE_SIZE[type]) {
                value = `Type ${type}, which TIFF doesn’t define: not read`;
            } else if (!inside(valueAt, size)) {
                value = 'Past the end';
                out.warnings.push(
                    `${name}’s ${tag} says its ${bytesLabel(size)} of values are at byte ${(valueAt - base).toLocaleString('en-US')}, past the end of the ${mode === 'exif' ? 'EXIF data' : 'file'}.`
                );
            } else if (type === 2) {
                let text = '';
                for (let k = 0; k < n && data[valueAt + k]; k++) text += String.fromCharCode(data[valueAt + k]);
                value = text.trim();
                remember(tag, value);
            } else if (type === 7 && VERSIONS.has(tag)) {
                raw = String.fromCharCode(...data.subarray(valueAt, valueAt + Math.min(n, 4)));
                value = /^\d{4}$/.test(raw) ? `${Number(raw.slice(0, 2))}.${raw.slice(2).replace(/0$/, '') || '0'}` : raw;
            } else if (type === 7 && (tag === 'UserComment' || tag === 'GPSProcessingMethod' || tag === 'GPSAreaInformation')) {
                const charset = String.fromCharCode(...data.subarray(valueAt, valueAt + 8)).replace(/\0+$/, '');
                const text =
                    charset === 'ASCII'
                        ? new TextDecoder('latin1')
                              .decode(data.subarray(valueAt + 8, valueAt + n))
                              .replace(/\0+$/, '')
                              .trim()
                        : '';
                value = text || (charset ? `${charset} text` : bytesLabel(n));
            } else if (type === 1 && tag.startsWith('XP')) {
                // Windows' tags: UTF-16LE text in bytes.
                value = new TextDecoder('utf-16le').decode(data.subarray(valueAt, valueAt + n)).replace(/\0+$/, '');
            } else if ((type === 7 || type === 1) && n > MAX_VALUES) {
                value = bytesLabel(n);
            } else if (type === 7) {
                value = Array.from(data.subarray(valueAt, valueAt + n), (b) => hex(b, 2)).join(' ');
            } else {
                const shown: string[] = [];
                const numbers: number[] = [];
                for (let k = 0; k < Math.min(n, MAX_VALUES); k++) {
                    const at = valueAt + k * TYPE_SIZE[type];
                    numbers.push(number(type, at));
                    shown.push(type === 5 || type === 10 ? rational(type, at) : String(+number(type, at).toPrecision(7)));
                }
                if ((type === 5 || type === 10) && !rationals.has(tag)) rationals.set(tag, numbers);
                remember(tag, numbers[0]);
                const stored = shown.join(', ') + (n > MAX_VALUES ? `, … (${n.toLocaleString('en-US')} in all)` : '');
                const meaning = n === 1 ? (tag === 'Flash' ? flash(numbers[0]) : MEANINGS[tag]?.[numbers[0]]) : undefined;
                const words = meaning ? undefined : pretty(tag, shown, numbers, n, (t) => units.get(t));
                value = meaning ? `${shown[0]} (${meaning})` : (words ?? stored);
                raw = stored;
                if (tag === 'ExifIFDPointer') pointers.push(['Exif IFD', base + numbers[0], EXIF_TAGS, false]);
                if (tag === 'GPSInfoIFDPointer') pointers.push(['GPS IFD', base + numbers[0], GPS_TAGS, false]);
                if (tag === 'InteroperabilityIFDPointer') pointers.push(['Interoperability IFD', base + numbers[0], INTEROP_TAGS, false]);
                // SubIFDs: more pictures of this one (a DNG's raw data, smaller previews).
                if (tag === 'SubIFDs') values({ type, count: n, at: valueAt }).forEach((o, k) => pointers.push([`${name} › SubIFD ${k + 1}`, base + o, TIFF_TAGS, true]));
            }
            // The entry's four parts, and the value where it's stored: in the entry when it fits in 4 bytes, else at its offset.
            const fits = size <= 4;
            const parts = [
                field('Tag', entry, 2, known ? `${id} (${term})` : String(id), 'The tag’s number, which says what the entry is.', 'Tag', `0x${hex(id, 4)}`),
                field('Type', entry + 2, 2, TYPE_NAME[type] ? `${TYPE_NAME[type]}: ${TYPE_ABOUT[type]}` : `${type}: no type TIFF defines`, 'What kind of values the entry holds.', 'Type', type),
                field(
                    'Count',
                    entry + 4,
                    4,
                    `${n.toLocaleString('en-US')} ${type === 2 ? 'character' : type === 1 || type === 6 || type === 7 ? 'byte' : 'value'}${n === 1 ? '' : 's'}`,
                    'How many values the entry holds, not how many bytes. Text counts its characters and the NUL after them.',
                    'Count',
                    n
                ),
                fits
                    ? field(
                          'Value',
                          entry + 8,
                          4,
                          value,
                          size < 4 ? 'The values themselves, since they fit in these 4 bytes, from the first byte on; the rest is padding.' : 'The values themselves, since they fit in these 4 bytes.',
                          'Value Offset',
                          raw
                      )
                    : field(
                          'Value at',
                          entry + 8,
                          4,
                          `Byte ${u32(entry + 8).toLocaleString('en-US')}`,
                          `Where the values are, ${from}, since they take more than 4 bytes.`,
                          'Value Offset',
                          u32(entry + 8)
                      ),
                ...(fits ? [] : [field('Value', valueAt, size, value, undefined, undefined, raw)]),
            ];
            children.push({ name: label, offset: entry, length: 12, value, note: about, term: known ? term : undefined, raw, children: parts });
        }
        const next = at + 2 + count * 12;
        children.push(
            field(
                'Next IFD at',
                next,
                4,
                u32(next) ? `Byte ${u32(next).toLocaleString('en-US')}` : '0 (none: this is the last)',
                `Where the next IFD in the chain starts, ${from}; 0 when there are no more.`,
                undefined,
                u32(next)
            )
        );
        out.fields.push({
            name,
            offset: at,
            length: 2 + count * 12 + 4,
            value: `${count.toLocaleString('en-US')} ${count === 1 ? 'entry' : 'entries'}`,
            note: ifdNote(name, mode),
            term: 'IFD',
            children,
        });
        for (const [label, offset, table, isImage] of pointers) readIfd(label, offset, table, isImage);
        return u32(next);
    };

    // The chain: a TIFF file's pages, or EXIF's picture and thumbnail.
    let next = u32(base + 4);
    for (let page = 0; next && page < 4096; page++) {
        const name = mode === 'exif' && page === 1 ? 'IFD1 (thumbnail)' : `IFD${page}`;
        next = readIfd(name, base + next, TIFF_TAGS, true);
    }

    // EXIF's thumbnail is a JPEG of its own.
    const ifd1 = mode === 'exif' ? out.images.find((i) => i.name === 'IFD1 (thumbnail)') : undefined;
    const [offset] = values(ifd1?.entries.get(0x0201));
    const [length] = values(ifd1?.entries.get(0x0202));
    if (offset !== undefined && length > 0 && inside(base + offset, length)) {
        out.thumbnail = { offset: base + offset, length };
        out.fields.push(field('Thumbnail', base + offset, length, bytesLabel(length), 'A small JPEG of the picture, which IFD1’s JPEGInterchangeFormat points to.'));
    }

    const latitude = angle('GPSLatitude', 'GPSLatitudeRef', 'N', 'S', 90, rationals.get('GPSLatitude'), out.tags.get('GPSLatitudeRef'), out.warnings);
    const longitude = angle('GPSLongitude', 'GPSLongitudeRef', 'E', 'W', 180, rationals.get('GPSLongitude'), out.tags.get('GPSLongitudeRef'), out.warnings);
    if (latitude !== undefined && longitude !== undefined) out.position = [latitude, longitude];
    else if ((latitude === undefined) !== (longitude === undefined))
        out.warnings.push(`The GPS gives a ${latitude === undefined ? 'longitude but no latitude' : 'latitude but no longitude'}, so there's no position to show.`);
    return out;
}

/**
 * A GPS latitude or longitude in degrees, north and east positive: EXIF stores it as three rationals, degrees, minutes
 * and seconds (cameras with finer fixes often put the fraction in the minutes and leave the seconds 0), and the side of
 * the world in a Ref tag of its own. Undefined when there's none, or none that's a place.
 */
function angle(tag: string, refTag: string, positive: string, negative: string, limit: number, parts: number[] | undefined, ref: number | string | undefined, warnings: string[]): number | undefined {
    if (!parts) return undefined;
    const what = tag === 'GPSLatitude' ? 'latitude' : 'longitude';
    if (parts.length !== 3) {
        warnings.push(
            `The GPS ${what} has ${parts.length.toLocaleString('en-US')} value${parts.length === 1 ? '' : 's'}, not the 3 (degrees, minutes and seconds) EXIF gives it, so it isn't shown on a map.`
        );
        return undefined;
    }
    const [d, m, s] = parts;
    if (m >= 60 || s >= 60)
        warnings.push(
            `The GPS ${what} has ${m >= 60 ? `${+m.toPrecision(6)} minutes` : `${+s.toPrecision(6)} seconds`}, more than the 59 there can be: a program that wrote it may have misplaced its parts, so the map may be wrong.`
        );
    const value = d + m / 60 + s / 3600;
    if (value > limit) {
        warnings.push(`The GPS ${what} is ${+value.toPrecision(8)}°, past the ${limit}° a ${what} can be, so it isn't shown on a map.`);
        return undefined;
    }
    if (ref !== positive && ref !== negative)
        warnings.push(
            ref === undefined
                ? `The GPS ${what} has no ${refTag} saying ${positive === 'N' ? 'north or south' : 'east or west'} of ${positive === 'N' ? 'the equator' : 'Greenwich'}: it's taken as ${positive === 'N' ? 'north' : 'east'}, and may be on the wrong side of the world.`
                : `The GPS ${what}'s ${refTag} is “${String(ref)}”, not “${positive}” or “${negative}”: it's taken as ${positive === 'N' ? 'north' : 'east'}, and may be on the wrong side of the world.`
        );
    return ref === negative ? -value : value;
}

/** Where a picture was taken, for its preview: a map, when the EXIF gives a position. */
export function whereTaken(exif: Tiff): { title: string; preview: Preview } | undefined {
    if (!exif.position) return undefined;
    const [latitude, longitude] = exif.position;
    const t = exif.tags;
    const altitude = t.get('GPSAltitude');
    const facts: [string, string][] = [];
    if (typeof altitude === 'number') facts.push(['Altitude', `${+altitude.toFixed(1)} m ${t.get('GPSAltitudeRef') === 1 ? 'below' : 'above'} sea level`]);
    const error = t.get('GPSHPositioningError');
    if (typeof error === 'number' && error > 0) facts.push(['Accurate to', `${+error.toFixed(1)} m`]);
    const date = t.get('GPSDateStamp');
    if (typeof date === 'string' && date) facts.push(['Fixed on', `${date.replace(/:/g, '-')} (UTC)`]);
    const preview: Preview = { kind: 'map', latitude, longitude, facts };
    if (t.get('GPSStatus') === 'V') preview.note = 'The receiver marked this fix void (GPSStatus “V”): the measurement was interrupted, so the position may be stale or wrong.';
    else if (latitude === 0 && longitude === 0) preview.note = 'Exactly 0° north, 0° east, in the Gulf of Guinea: what a camera with no fix often writes.';
    return { title: 'Where it was taken', preview };
}

/** The headline facts EXIF gives: the camera, when, the exposure, where. */
/** What an IFD holds, by where it is. */
function ifdNote(name: string, mode: 'exif' | 'file'): string {
    if (name === 'Exif IFD') return 'An image file directory of the camera’s settings when the picture was taken.';
    if (name === 'GPS IFD') return 'An image file directory of where the picture was taken.';
    if (name === 'Interoperability IFD') return 'An image file directory saying which rules the file follows, so other programs can read it.';
    if (name.includes('SubIFD')) return 'An image file directory of another picture of this one: a preview, or a camera’s raw data.';
    if (mode === 'exif') return name === 'IFD0' ? 'An image file directory of the main picture’s tags.' : 'An image file directory of the thumbnail’s tags.';
    return 'An image file directory: a page’s tags, which say its size, how it’s stored and where its data is.';
}

export function exifSummary(exif: Tiff): [string, string][] {
    const t = exif.tags;
    const out: [string, string][] = [];
    const camera = [t.get('Make'), t.get('Model')].filter((v) => typeof v === 'string' && v) as string[];
    // Models often repeat the make ("Canon" "Canon EOS 40D").
    if (camera.length) out.push(['Camera', camera.length === 2 && camera[1].toLowerCase().startsWith(camera[0].toLowerCase()) ? camera[1] : camera.join(' ')]);
    const taken = t.get('DateTimeOriginal') ?? t.get('DateTime');
    if (typeof taken === 'string' && taken) out.push(['Taken', taken.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3')]);
    const exposure: string[] = [];
    const time = t.get('ExposureTime');
    if (typeof time === 'number' && time > 0) exposure.push(time < 1 ? `1/${Math.round(1 / time)} s` : `${+time.toPrecision(3)} s`);
    const f = t.get('FNumber');
    if (typeof f === 'number' && f > 0) exposure.push(`f/${+f.toPrecision(3)}`);
    const iso = t.get('ISOSpeedRatings');
    if (typeof iso === 'number' && iso > 0) exposure.push(`ISO ${iso}`);
    const focal = t.get('FocalLength');
    if (typeof focal === 'number' && focal > 0) exposure.push(`${+focal.toPrecision(4)} mm`);
    if (exposure.length) out.push(['Exposure', exposure.join(', ')]);
    const orientation = t.get('Orientation');
    if (typeof orientation === 'number' && orientation > 1)
        out.push([
            'Orientation',
            ['', '', 'Mirrored', 'Rotated 180°', 'Mirrored vertically', 'Mirrored, rotated 270°', 'Rotated 90° clockwise', 'Mirrored, rotated 90°', 'Rotated 270° clockwise'][orientation] ??
                String(orientation),
        ]);
    if (exif.position) out.push(['GPS', exif.position.map((d) => d.toFixed(6)).join(', ')]);
    return out;
}

/** The Flash tag's bits: fired, the strobe's return, the mode, red-eye. */
function flash(v: number): string {
    if (v & 0x20) return 'No flash';
    const parts = [v & 1 ? 'Fired' : "Didn't fire"];
    const mode = (v >> 3) & 3;
    if (mode) parts.push(['', 'compulsory', 'suppressed', 'auto'][mode]);
    if (v & 0x40) parts.push('red-eye reduction');
    return parts.join(', ');
}
