from pathlib import Path
p = Path(r"src/routes/orders.routes.ts")
t = p.read_text(encoding='utf-8', errors='replace')
old = '''  if (status === 'entregado' && !order.facturaImage) {
      res.status(400).json({ error: 'Debe subir una factura/evidencia antes de marcar el pedido como entregado' });
      return;
    }'''
# already replaced in status block? check
if "incidencia" in t and "emitOrderEvent(io, 'pedido-estado-cambiado'" in t:
    print("status already patched")
else:
    print("status not patched")
# Add incident endpoint before export default or before delete
incident = r'''
router.put('/:id/incident', authenticateToken, validateBody({ type:{required:true,type:'string',enum:['cliente_ausente','direccion_incorrecta','rechazo','danado','otro']}, reason:{required:true,type:'string',minLength:3,maxLength:500}, note:{type:'string',maxLength:500}, photo:{type:'string',maxLength:20000000}, resolution:{type:'string',enum:['reprogramar','devolver','cancelar']} }), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { type, reason, note, photo, resolution } = req.body;
    const order = await database.getCollection<Order>('orders').findOne({ id });
    if (!order) { res.status(404).json({ error: 'Pedido no encontrado' }); return; }
    const check = await canManageOrderStatus(req, order, 'incidencia');
    if (!check.ok) { res.status(check.code || 403).json({ error: check.error }); return; }
    const actor = check.user;
    const now = new Date();
    const incident = { type, reason, note: note || '', photo: photo || '', reportedBy: actor?.id || '', reportedAt: now, ...(resolution ? { resolution } : {}) };
    const obs = `Incidencia: ${reason}`;
    const historial = [...(order.historial || []), { status: 'incidencia' as OrderStatus, fecha: now, observaciones: obs }];
    const result = await database.getCollection<Order>('orders').findOneAndUpdate({ id }, { $set: { status: 'incidencia', incident, historial, updatedAt: now } }, { returnDocument: 'after' });
    await crearRegistro(database, 'Incidencia', 'Pedidos', `Pedido #${id.slice(-8)} reportó incidencia: ${reason}`, { pedidoId: id, incident }, actor?.nombreCompleto || actor?.username || 'Sistema');
    emitOrderEvent(req.app.get('io'), 'pedido-incidencia', { orderId: id, status: 'incidencia', previousStatus: order.status, incident, actorId: actor?.id || null, order: result });
    res.json(result);
  } catch (error) {
    console.error('Error reporting incident:', error);
    res.status(500).json({ error: 'Error al reportar incidencia' });
  }
});
'''
if "router.put('/:id/incident'" not in t:
    t = t.replace("router.delete('/:id', authenticateToken,", incident + "router.delete('/:id', authenticateToken,", 1)
    p.write_text(t, encoding='utf-8')
    print('incident added')
else:
    print('incident exists')
