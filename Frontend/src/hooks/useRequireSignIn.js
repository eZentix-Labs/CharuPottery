import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { authState } from '../utils/authRedirect';

/**
 * For actions that need an account. Returns true when signed in; otherwise
 * takes the visitor straight to sign-up (which brings them back) and returns false.
 */
export default function useRequireSignIn() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(() => {
    if (user) return true;
    navigate('/register', { state: authState(location) });
    return false;
  }, [user, navigate, location]);
}
