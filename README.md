# Griddy v1.0

**Rain on a grid, in 3D: see where the runoff goes.**

Griddy rains a storm onto a ground surface and shows what the runoff does over time: it fills
the low points, spills, and runs across the site. Add a pit and pipe network and part of the
flow goes underground. It is a single page that runs in the browser: nothing is uploaded
anywhere, and it works offline once loaded (only searching for a site, the aerial photo and the
IFD look-up need a connection).

**Live tool:** open `index.html` (on GitHub Pages it is the page at this folder's URL).
Search for a Queensland address, or press **Try the demonstration catchment**, then **Run**,
to see it working.

Griddy shares Groundwork's workspace, so it reads as part of the same suite as Groundwork,
Sandpit, Mosh Pit and Crosscut: the same dark palette, terracotta accent, narrow type and
brand mark style.

## What it does

- **Search for a site:** type a Queensland address or a lot on plan. Griddy finds it in the
  State's address points, the way Groundwork does, and opens a full-screen map of the place: the
  aerial photo, the State's contours with their levels written on, and the lot boundaries. Drag
  to move about and scroll or pinch to zoom; the pictures are fetched afresh for wherever you
  look. Press **Draw the simulation area**, click round its edge (or use the lot, or the whole
  view) and **Finish**: the ground for that area is fetched, trimmed to it, and shown in 3D with
  the aerial laid on it, ready to run.
- **Ground for a searched site:** the State's LiDAR ground model where it has one (bare-earth
  levels 1 m apart, a small download; the 30 m SRTM model elsewhere). Choose **Contours** on the
  start screen to build it from the State's contour lines instead, as Groundwork fetches them
  (1 m, otherwise 5 m or 10 m): a far bigger download, because the State sends each contour
  line whole.
- **Surface:** a DEM as GeoTIFF, ESRI ASCII grid (.asc) or XYZ points; a TIN as LandXML or DXF
  3D faces; or a Sandpit (.spt) or Groundwork project with its surface.
- **Pits and pipes:** from a Sandpit or Groundwork project, or a LandXML pipe network. Inlet
  pits take water from the surface, pipes carry it on up to their capacity, and it comes back
  out at the outlets.
- **Rainfall:** Brisbane design storms are built in (BoM 2016 IFD, Brisbane CBD). For another site,
  **Get the IFD from the ARR Data Hub** fetches the IFD depth tables at the middle of the surface
  (or a latitude and longitude you type): the Data Hub's default table for the place on the 2030 and
  1961-1990 baselines, and each dataset behind it (BoM 2016, and QRA SEQ 2025 in south-east
  Queensland). You choose which one the storms use. If the Data Hub cannot be reached from the page,
  open its results in a new tab, save them and import the file. You can also import a BoM IFD CSV,
  the ARR Data Hub temporal patterns, or a recorded storm as CSV.
- **Storm events:** keep several, each with its own results, and toggle between them.
- **3D and plan views:** depth, velocity, water level and ARR flood hazard, at a time or as the
  maximum over the storm; flow tracers, falling rain, a time slider, and the depth over time at
  any point you click.
- **Heat maps:** flat plan maps of depth, velocity or depth × velocity at the critical times of
  the storm, in hard colour bands with the legend down the side, on a sheet you can save.
- **Exports:** maximum depth grid (.asc), results (.csv), a picture of the view and the heat map
  sheet (.png). Each carries the version and iteration.

## How it works

- **Surface flow:** square cells, with the local inertial form of the shallow water equations
  (Bates et al. 2010; de Almeida et al. 2012), Manning friction and an adaptive time step.
  Volume is conserved, and the balance is reported with the results.
- **Losses:** initial and continuing loss on the pervious share of the surface.
- **Pits:** weir or orifice, whichever is less, reduced by a blockage factor.
- **Pipes:** each carries what arrives up to its full-bore Manning capacity under the head
  available; what will not fit stays on the surface or comes back up at the pit.
- **Hazard:** H1 to H6 by the combined curves of ARR 2019 Book 6 Chapter 7.
- **Ground from contours:** from each cell, sixteen lines are looked along both ways to the
  first contour each way; a line that finds two different levels gives a level by proportion,
  and the steepest lines count most. A gully floor therefore falls from one contour to the
  next and is not dammed at the level of the contour either side.

## What it is not

Griddy is for a first look at how a site behaves. It is not a design model: there is no
hydraulic grade line through the network, no storage or travel time in the pipes, and one
roughness and one loss setting for the whole surface. The LiDAR ground model is bare earth at
1 m: buildings are not in it, and kerbs and narrow drains only partly. Ground built from
contours holds nothing smaller than the contour interval, and a hilltop or the floor of a
hollow is flat at its last contour. Water reaching the edge of the simulation
area leaves the model, and nothing runs on from outside it. Check anything that matters in DRAINS,
TUFLOW or HEC-RAS.

## Rebuilding from source

The sources are in `src/`. No libraries are used. With Python 3:

```
cd src
python3 build.py 9    # writes ../index.html, stamped with the iteration number given
```

## Data

Built-in rainfall: Bureau of Meteorology 2016 design rainfall (IFD) for Brisbane CBD.
IFD tables for other places: ARR Data Hub (data.arr-software.org). BoM IFD (2016) © Commonwealth of
Australia (Bureau of Meteorology), CC BY 4.0. The enveloped and rebaselined tables are the Data Hub's
adaptations and are not endorsed by the Bureau.
Addresses, lot boundaries, ground model, contours and aerial imagery, when a site is searched
for: © State of Queensland (Department of Resources), CC BY. The ground model includes material
© Commonwealth of Australia (Geoscience Australia).

---

Created by James Blyth using Claude.
