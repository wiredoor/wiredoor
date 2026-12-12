export const SAFE_NGINX_LOCATION_PATTERN =
  /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/;

export const BACKEND_HOST_PATTERN = /^[\w.:-]+$/;

export const NET_INTERFACE_PATTERN = /^[\w.][\w.-]*$/;

export const NODE_NAME_PATTERN =
  /^(?!(?:.*\.)?[0-9]+$)[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?)*$/i;

export const ORDER_BY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*,(asc|desc)$/;
